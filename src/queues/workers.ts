import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import { DelayedJobStatus, LeadStatus, MessageRole, MessageStatus, OfferStatus } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { telegramClient } from '../telegram/telegramClient';
import { createPaymentForLead, buildPaymentLinkMessage } from '../payments/paymentService';
import { getAiSettings, type AiManagerSettings } from '../settings/settingsService';
import { ensureLeadEstimate } from '../agent/estimateEngine';
import {
  buildHumanizedSendPlan,
  buildHumanizerConfig,
  maybeMarkRead,
  recordHumanizerEvent,
  recordHumanizerPlan,
  scenarioFromInput,
  scheduleFollowUpAfterAssistantReply,
  shouldAbortHumanizedSend,
  shouldSkipStaleFollowUp,
  sleep as humanizerSleep,
  waitWithTyping,
  isProtectedPurpose,
  humanizeText,
  type HumanizerConfig,
  type OutboundPurpose,
} from '../agent/humanizer';
import {
  notifyAdmin,
  notifyAssistantDraft,
  notifyHumanNeeded,
  notifyPaymentLinkSent,
} from '../admin/adminNotifier';
import { extractBriefFields, generateBriefSummary, getMissingFields, mergeBrief } from '../agent/briefEngine';
import { generateBusinessResponse, type HistoryMessage } from '../agent/responseGenerator';
import { reviewReply } from '../agent/critic/replyCritic';
import { loadLeadProfile } from '../agent/profile/leadProfileService';
import { buildProfilePromptBlock } from '../agent/profile/profileSummary';
import { emptyLeadProfile } from '../agent/profile/types';
import { runBrain } from '../agent/brain/brainRuntime';
import { isQuietHours, msUntilMorning } from '../agent/followup/followupRules';
import { sanitizeClientMessage } from '../agent/clientMessageStyleGuard';
import { maybeRefreshLeadMemory } from '../agent/leadMemoryService';
import { selectOffer } from '../agent/offerEngine';
import { createRedisConnection } from './redis';
import {
  getOutboundQueue,
  OUTBOUND_QUEUE_NAME,
  scheduleOutboundMessage,
  type OutboundJobData,
} from './messageQueue';

type ConversationHistoryRow = { role: string; text: string };

/** Exported for tests. */
export async function loadHistory(leadId: string): Promise<HistoryMessage[]> {
  // Last 20 messages (not the first 20), returned in chronological order.
  const messages = (await prisma.conversationMessage.findMany({
    where: { leadId, role: { in: [MessageRole.user, MessageRole.assistant] } },
    orderBy: { createdAt: 'desc' },
    take: 20,
  })) as ConversationHistoryRow[];
  return messages.reverse().map((message: ConversationHistoryRow) => ({
    role: message.role === MessageRole.assistant ? 'assistant' : 'user',
    text: message.text,
  }));
}

async function updateBriefFromHistory(leadId: string): Promise<any> {
  // Last 30 user messages in chronological order — new facts in a long dialog
  // must keep reaching the brief (the merge with the existing brief is cumulative).
  const messages = (
    (await prisma.conversationMessage.findMany({
      where: { leadId, role: MessageRole.user },
      orderBy: { createdAt: 'desc' },
      take: 30,
    })) as Array<{ text: string }>
  ).reverse();
  const existing = await prisma.brief.findUnique({ where: { leadId } });
  const patch = extractBriefFields(messages);
  const merged = mergeBrief(existing, patch);
  const missing = getMissingFields(merged);
  const generatedSummary = missing.length === 0 ? generateBriefSummary(merged) : existing?.generatedSummary;

  await prisma.brief.upsert({
    where: { leadId },
    create: {
      leadId,
      niche: merged.niche ?? null,
      task: merged.task ?? null,
      websiteOrSocials: merged.websiteOrSocials ?? null,
      references: merged.references ?? null,
      problem: merged.problem ?? null,
      desiredResult: merged.desiredResult ?? null,
      timeline: merged.timeline ?? null,
      budget: merged.budget ?? null,
      decisionMaker: merged.decisionMaker ?? null,
      generatedSummary: generatedSummary ?? null,
      missingFields: missing,
    },
    update: {
      niche: merged.niche ?? null,
      task: merged.task ?? null,
      websiteOrSocials: merged.websiteOrSocials ?? null,
      references: merged.references ?? null,
      problem: merged.problem ?? null,
      desiredResult: merged.desiredResult ?? null,
      timeline: merged.timeline ?? null,
      budget: merged.budget ?? null,
      decisionMaker: merged.decisionMaker ?? null,
      generatedSummary: generatedSummary ?? null,
      missingFields: missing,
    },
  });

  await prisma.lead.update({
    where: { id: leadId },
    data: { status: missing.length === 0 ? LeadStatus.brief_ready : LeadStatus.brief_in_progress },
  });

  return merged;
}

async function createOrLoadOffer(leadId: string, latestText: string, brief: any) {
  const selection = selectOffer({ brief, latestText });
  if (selection.humanNeeded || !selection.product) {
    await prisma.lead.update({ where: { id: leadId }, data: { status: LeadStatus.human_needed } });
    await notifyHumanNeeded({
      leadId,
      client: leadId,
      reason: selection.reason,
      message: latestText,
    });
    return null;
  }

  const existing = await prisma.offer.findFirst({
    where: { leadId, productCode: selection.product.code, status: OfferStatus.proposed },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) return selection.product;

  await prisma.offer.create({
    data: {
      leadId,
      productCode: selection.product.code,
      title: selection.product.title,
      amountRub: selection.product.amount,
      currency: selection.product.currency,
      description: selection.product.description,
    },
  });
  await prisma.lead.update({ where: { id: leadId }, data: { status: LeadStatus.offer_ready } });
  return selection.product;
}

/** Exported for tests (validator-gate acceptance). */
export async function resolveJobText(job: Job<OutboundJobData>): Promise<string | null> {
  const data = job.data;
  if (data.kind === 'fixed') return data.text ?? null;

  const lead = await prisma.lead.findUnique({ where: { id: data.leadId } });
  if (!lead) return null;

  const history = await loadHistory(data.leadId);
  const latestText = [...history].reverse().find((message) => message.role === 'user')?.text ?? '';
  const brief = await updateBriefFromHistory(data.leadId);

  if (data.kind === 'payment') {
    const selection = selectOffer({ brief, latestText, paymentReady: true });
    if (selection.humanNeeded || !selection.product) {
      await prisma.lead.update({ where: { id: data.leadId }, data: { status: LeadStatus.human_needed } });
      await notifyHumanNeeded({
        leadId: data.leadId,
        client: lead.username ?? data.leadId,
        reason: selection.reason,
        message: latestText,
      });
      return 'Тут лучше, чтобы менеджер сам подключился перед оплатой. Я передал ему диалог.';
    }
    const payment = await createPaymentForLead(data.leadId, selection.product.code);
    await notifyPaymentLinkSent({
      leadId: data.leadId,
      productTitle: payment.productTitle,
      amountRub: payment.amountRub,
    });
    return buildPaymentLinkMessage(payment);
  }

  const briefReady = getMissingFields(brief).length === 0;
  if (briefReady) {
    // Persist a draft estimate (once per lead) so it shows up in the admin.
    await ensureLeadEstimate({ leadId: data.leadId, latestText, brief });
  }
  const offer = briefReady ? await createOrLoadOffer(data.leadId, latestText, brief) : null;
  const classification = data.classification ?? {
    intent: 'business_lead' as const,
    confidence: 0.5,
    allowedTopic: true,
    shouldReply: true,
    requiresApproval: false,
    reason: 'worker fallback',
    suggestedDelayBucket: 'normal' as const,
  };

  // Cumulative lead profile (roadmap §2): injected into generation so the bot
  // doesn't re-ask known facts, and reused by the critic below.
  const profile = await loadLeadProfile(data.leadId).catch(() => null);
  const leadMemory = await maybeRefreshLeadMemory(data.leadId);

  // Brain 3.0 (spec §30, opt-in via BRAIN_ENABLED): plan → compose → critic. When
  // on it REPLACES the direct generate+critic path; on any failure it falls
  // through to the legacy path below (safe by construction).
  if (env.BRAIN_ENABLED) {
    const brain = await runBrain({
      lead: { id: lead.id, status: lead.status, stage: lead.stage, username: lead.username },
      latestText,
      history,
      classification,
      brief,
      briefMissing: getMissingFields(brief),
      offer,
      leadMemory,
      profile: profile ?? emptyLeadProfile(),
    }).catch(() => null);

    if (brain) {
      if (brain.requiresApproval) {
        const existing = await prisma.humanApproval.findFirst({
          where: { leadId: data.leadId, type: 'risky_reply', status: 'pending', question: latestText },
        });
        await prisma.lead.update({ where: { id: data.leadId }, data: { status: LeadStatus.human_needed } });
        if (!existing) {
          await prisma.humanApproval.create({
            data: {
              leadId: data.leadId,
              type: 'risky_reply',
              question: latestText,
              proposedResponse: brain.text,
              rawJson: { brain: { goal: brain.plan.primaryGoal, riskLevel: brain.plan.safety.riskLevel, issues: brain.critic.issues } } as any,
            },
          });
          await notifyAssistantDraft({
            leadId: data.leadId,
            client: lead.username ?? data.leadId,
            reason: brain.critic.issues.map((i) => i.type).join(', ') || brain.plan.safety.approvalReason || 'brain_approval',
            question: latestText,
            draft: brain.text,
          });
        }
        return null;
      }
      return brain.text;
    }
    // brain returned null (error) → fall through to the legacy path.
  }

  const generated = await generateBusinessResponse({
    latestText,
    history,
    classification,
    brief,
    offer,
    leadMemory,
    profileBlock: profile ? buildProfilePromptBlock(profile) : null,
  });

  // Reply Critic / QA gate (roadmap §4; folds in the spec §12 safety validator).
  // Independent of style memory: REPLY_VALIDATOR_ENABLED (default true) guards
  // every LLM/fallback reply. The cumulative lead profile lets the critic catch a
  // re-asked field or a payment push that's too early.
  // Even with the safety validator off, still de-robotize generated text
  // (unless the human-voice layer is explicitly disabled).
  if (!env.REPLY_VALIDATOR_ENABLED) return env.REPLY_HUMANIZE_ENABLED ? humanizeText(generated) : generated;

  const review = reviewReply({
    draft: generated,
    intent: classification.intent,
    allowedTopic: classification.allowedTopic,
    readiness: profile?.sales.readiness,
    doNotRepeat: profile?.conversation.doNotRepeat,
  });

  if (review.requiresHumanApproval) {
    // Idempotent under BullMQ retries: only create the approval + notify once per
    // pending risky reply for this message; the lead status update is harmless to repeat.
    const existing = await prisma.humanApproval.findFirst({
      where: { leadId: data.leadId, type: 'risky_reply', status: 'pending', question: latestText },
    });
    await prisma.lead.update({ where: { id: data.leadId }, data: { status: LeadStatus.human_needed } });
    if (!existing) {
      await prisma.humanApproval.create({
        data: {
          leadId: data.leadId,
          type: 'risky_reply',
          question: latestText,
          proposedResponse: review.proposedDraft,
          rawJson: { issues: review.issues, score: review.score } as any,
        },
      });
      await notifyAssistantDraft({
        leadId: data.leadId,
        client: lead.username ?? data.leadId,
        reason: review.issues.map((i) => i.code).join(', ') || 'needs_review',
        question: latestText,
        draft: review.proposedDraft,
      });
    }
    return null;
  }

  return review.fixedText ?? review.safeText;
}

export interface SupersedeDeps {
  queue?: Pick<ReturnType<typeof getOutboundQueue>, 'getJobs'>;
}

/**
 * True when a strictly NEWER outbound job for this chat exists in the queue —
 * including ACTIVE siblings. Two jobs for one chat CAN be active at once
 * (concurrency>1, no per-chat lock), so we must inspect 'active' too; and we
 * must compare by recency (generatedAt, with jobId as a deterministic
 * tiebreaker) rather than mere existence, otherwise two concurrent jobs would
 * each see the other and BOTH skip. Only the older defers; the newest proceeds.
 *
 * Keyed on "a newer reply job exists", not "a newer message exists": if the
 * newer message scheduled nothing (no_reply/policy-blocked), this job is NOT
 * superseded and still answers, so a real question is never left unanswered.
 */
export async function isJobSuperseded(
  data: OutboundJobData,
  currentJobId: string | undefined,
  deps: SupersedeDeps = {},
): Promise<boolean> {
  const queue = deps.queue ?? getOutboundQueue();
  const pending = await queue.getJobs(['waiting', 'delayed', 'prioritized', 'active'], 0, 500);
  const mine = data.generatedAt ?? '';
  const myId = currentJobId ?? '';
  return pending.some((job) => {
    if (job.id === currentJobId) return false;
    if (job.data?.chatId !== data.chatId) return false;
    if (job.data?.businessConnectionId !== data.businessConnectionId) return false;
    const other = job.data?.generatedAt ?? '';
    // ISO-8601 timestamps compare lexicographically = chronologically.
    if (other > mine) return true;
    if (other === mine && (job.id ?? '') > myId) return true;
    return false;
  });
}

/**
 * Read-only pre-send check: has a reply at least as new as this job's
 * generatedAt ALREADY been delivered for this lead? The marker
 * (Lead.lastOutboundGeneratedAt) is advanced only AFTER a successful send, so:
 *   - a newer sibling that already sent (completion-window race the queue check
 *     misses once it leaves 'active') → marker > this → true → skip;
 *   - this same job retrying AFTER a successful send (BullMQ attempts) →
 *     marker == this → true → skip (no duplicate delivery);
 *   - this job retrying after a FAILED send → marker not yet advanced (< this
 *     or null) → false → resend (attempts:3 still works — the critical part).
 */
export async function isReplyAlreadySent(
  leadId: string,
  generatedAt: string,
  deps: { prisma?: typeof prisma } = {},
): Promise<boolean> {
  const db = deps.prisma ?? prisma;
  const lead = await db.lead.findUnique({
    where: { id: leadId },
    select: { lastOutboundGeneratedAt: true },
  });
  const marker = lead?.lastOutboundGeneratedAt;
  return Boolean(marker && marker.getTime() >= new Date(generatedAt).getTime());
}

/**
 * Monotonically advance the marker to this job's generatedAt AFTER a successful
 * send (never lowers it, so a concurrent newer reply that already advanced it
 * stays). Called post-send so a transient send failure leaves the marker
 * untouched and the BullMQ retry can re-deliver.
 */
export async function advanceReplyMarker(
  leadId: string,
  generatedAt: string,
  deps: { prisma?: typeof prisma } = {},
): Promise<void> {
  const db = deps.prisma ?? prisma;
  const at = new Date(generatedAt);
  await db.lead.updateMany({
    where: {
      id: leadId,
      OR: [{ lastOutboundGeneratedAt: null }, { lastOutboundGeneratedAt: { lt: at } }],
    },
    data: { lastOutboundGeneratedAt: at },
  });
}

async function markJob(jobId: string | undefined, status: DelayedJobStatus): Promise<void> {
  await prisma.delayedJobLog.updateMany({ where: { jobId }, data: { status } });
}

type TelegramSendClient = Pick<typeof telegramClient, 'sendMessage' | 'sendChatAction' | 'readBusinessMessage'>;

export interface SendHumanizedReplyInput {
  job: Pick<Job<OutboundJobData>, 'id' | 'data'>;
  text: string;
  aiSettings: AiManagerSettings | null;
}

export interface SendHumanizedReplyDeps {
  telegram?: TelegramSendClient;
  sleep?: (ms: number) => Promise<void>;
  config?: HumanizerConfig;
  /**
   * Stale check re-run before every chunk + on each typing pulse. Default: a new
   * client message / human takeover / superseding job aborts (spec §17).
   */
  shouldAbort?: () => Promise<boolean>;
}

export interface SendHumanizedReplyResult {
  sentChunks: string[];
  aborted: boolean;
  scenario: string;
  purpose: OutboundPurpose;
  totalChunks: number;
}

/**
 * Humanized delivery (spec §16-§18): mark the message read after a short delay,
 * then stream the reply as meaning-based chunks, each preceded by a live typing
 * loop and followed by a human pause. The first chunk reply-quotes the client
 * message; a newer client message during typing/pauses aborts the rest (stale
 * guard). Fully injectable (telegram / sleep / abort / config) for unit tests.
 */
export async function sendHumanizedReply(
  input: SendHumanizedReplyInput,
  deps: SendHumanizedReplyDeps = {},
): Promise<SendHumanizedReplyResult> {
  const data = input.job.data;
  const telegram = deps.telegram ?? telegramClient;
  const sleepImpl = deps.sleep ?? humanizerSleep;
  const config = deps.config ?? buildHumanizerConfig(input.aiSettings);

  const scenario =
    data.scenario ??
    scenarioFromInput({
      kind: data.kind,
      purpose: data.purpose,
      delayBucket: data.delayBucket,
      classificationIntent: data.classification?.intent,
      text: input.text,
    });
  const purpose: OutboundPurpose =
    data.purpose ?? (data.kind === 'payment' ? 'payment' : data.kind === 'fixed' ? 'fixed_reply' : 'reply');

  const plan = buildHumanizedSendPlan(
    {
      leadId: data.leadId,
      chatId: data.chatId,
      businessConnectionId: data.businessConnectionId,
      delayBucket: data.delayBucket,
      scenario,
      purpose,
      text: input.text,
      replyToMessageId: data.replyToMessageId,
      generatedAt: data.generatedAt,
      latestUserMessageTelegramId: data.replyToMessageId,
      answerSpeedMode: input.aiSettings?.answerSpeedMode,
      typingIndicatorEnabled: input.aiSettings?.typingIndicatorEnabled,
      messageChunkingEnabled: input.aiSettings?.messageChunkingEnabled,
      maxChunkLength: input.aiSettings?.maxChunkLength,
    },
    config,
  );

  await recordHumanizerPlan({ leadId: data.leadId, jobId: input.job.id ?? undefined, plan }).catch(() => undefined);

  // Read receipt: mark the client message read after a short human delay (§13).
  // Gated on the plan wanting one (readDelayMs > 0), so instant/off mode does no
  // read manipulation at all (= old behavior).
  await maybeMarkRead({
    client: telegram,
    enabled: config.readReceiptsEnabled && plan.readDelayMs > 0,
    businessConnectionId: data.businessConnectionId,
    chatId: data.chatId,
    telegramMessageId: data.replyToMessageId,
    delayMs: plan.readDelayMs,
    sleepImpl,
  });

  const abort =
    deps.shouldAbort ??
    (() =>
      shouldAbortHumanizedSend(
        {
          leadId: data.leadId,
          chatId: data.chatId,
          businessConnectionId: data.businessConnectionId,
          generatedAt: data.generatedAt,
          kind: data.kind,
          purpose,
          currentJobId: input.job.id ?? undefined,
        },
        { isSuperseded: () => isJobSuperseded(data, input.job.id ?? undefined) },
      ));

  const sentChunks: string[] = [];
  for (const [index, chunk] of plan.chunks.entries()) {
    if (await abort()) return { sentChunks, aborted: true, scenario, purpose, totalChunks: plan.chunks.length };

    const typing = await waitWithTyping({
      client: telegram,
      chatId: data.chatId,
      businessConnectionId: data.businessConnectionId,
      durationMs: chunk.typingDelayMs,
      pulseMs: config.typingPulseMs,
      enabled: config.typingEnabled,
      shouldAbort: abort,
      sleepImpl,
    });
    if (typing === 'aborted') return { sentChunks, aborted: true, scenario, purpose, totalChunks: plan.chunks.length };

    await telegram.sendMessage({
      chatId: data.chatId,
      text: chunk.text,
      businessConnectionId: data.businessConnectionId,
      // Reply-quote only the first chunk.
      replyToMessageId: index === 0 ? data.replyToMessageId : undefined,
    });
    sentChunks.push(chunk.text);

    if (chunk.pauseAfterMs > 0) {
      const pause = await waitWithTyping({
        client: telegram,
        chatId: data.chatId,
        businessConnectionId: data.businessConnectionId,
        durationMs: chunk.pauseAfterMs,
        pulseMs: config.typingPulseMs,
        enabled: config.typingEnabled,
        shouldAbort: abort,
        sleepImpl,
      });
      if (pause === 'aborted') return { sentChunks, aborted: true, scenario, purpose, totalChunks: plan.chunks.length };
    }
  }

  return { sentChunks, aborted: false, scenario, purpose, totalChunks: plan.chunks.length };
}

/**
 * A payment link and an already-parsed brief analysis must ALWAYS reach the
 * client: a newer client message during their wait must NOT supersede them (the
 * client gets an additional reply instead of losing the link / разбор). They are
 * therefore exempt from the supersede guards AND the completion-window marker
 * check — a rare retry-duplicate of an idempotent link/разбор is preferable to a
 * silent drop. (Review fix: guard #1 previously dropped payment jobs.)
 */
function isExemptFromStaleGuards(data: OutboundJobData): boolean {
  return data.kind === 'payment' || isProtectedPurpose(data.purpose);
}

async function processOutboundJob(job: Job<OutboundJobData>): Promise<void> {
  const data = job.data;
  const lead = await prisma.lead.findUnique({ where: { id: data.leadId } });

  if (!lead) {
    await prisma.delayedJobLog.updateMany({
      where: { jobId: job.id },
      data: { status: DelayedJobStatus.skipped },
    });
    return;
  }

  if (!data.businessConnectionId) {
    // Never fall back to a normal bot-chat send; skip and surface to admin instead.
    await prisma.delayedJobLog.updateMany({
      where: { jobId: job.id },
      data: { status: DelayedJobStatus.skipped },
    });
    await notifyAdmin(
      `Outbound reply skipped: missing business_connection_id (lead ${data.leadId})`,
    ).catch(() => undefined);
    return;
  }

  if (lead.status === LeadStatus.human_takeover || lead.status === LeadStatus.blocked) {
    await prisma.delayedJobLog.updateMany({
      where: { jobId: job.id },
      data: { status: DelayedJobStatus.skipped },
    });
    return;
  }

  // Stale-job guard #1: the debounce removes waiting/delayed jobs, but an
  // ACTIVE job can already be answering an old message. Skip before doing the
  // expensive generation work if a newer reply is already queued for this chat.
  // Payment links and brief analyses are exempt (they must always be delivered).
  if (!isExemptFromStaleGuards(data) && (await isJobSuperseded(data, job.id))) {
    await markJob(job.id, DelayedJobStatus.superseded);
    return;
  }

  // Follow-up staleness (spec §20.4): a due reminder is dropped if the lead
  // already re-engaged (a newer client message) or left an eligible funnel state.
  if (
    data.purpose === 'follow_up' &&
    (await shouldSkipStaleFollowUp({ leadId: data.leadId, followUpAnchorAt: data.followUpAnchorAt }))
  ) {
    await markJob(job.id, DelayedJobStatus.superseded);
    await recordHumanizerEvent({ leadId: data.leadId, type: 'humanizer_follow_up_skipped', payload: { jobId: job.id } });
    return;
  }

  // Night guard (roadmap §9): never write a reminder at 3am — defer it to ~09:00.
  if (data.purpose === 'follow_up' && isQuietHours(new Date(), env.HUMANIZER_TIMEZONE)) {
    await scheduleOutboundMessage({
      kind: 'fixed',
      purpose: 'follow_up',
      scenario: 'follow_up',
      leadId: data.leadId,
      chatId: data.chatId,
      businessConnectionId: data.businessConnectionId,
      text: data.text ?? '',
      delayBucket: 'quick',
      customDelayMs: msUntilMorning(new Date(), env.HUMANIZER_TIMEZONE),
      followUpAnchorAt: data.followUpAnchorAt,
    }).catch(() => undefined);
    await markJob(job.id, DelayedJobStatus.superseded);
    await recordHumanizerEvent({ leadId: data.leadId, type: 'humanizer_follow_up_skipped', payload: { jobId: job.id, reason: 'quiet_hours' } });
    return;
  }

  const resolved = await resolveJobText(job);
  if (!resolved) {
    await prisma.delayedJobLog.updateMany({
      where: { jobId: job.id },
      data: { status: DelayedJobStatus.skipped },
    });
    return;
  }
  // Plain-text normalization + strict client style guard for every outgoing
  // message (single choke point): no bold/stars, no long dash, no decorative
  // dividers, no markdown tables (spec §2).
  const text = env.REPLY_STRIP_FORMATTING ? sanitizeClientMessage(resolved) : resolved;

  // Stale-job guard #2: the client may have written DURING generation (an LLM
  // call takes seconds). Re-check the queue for a newer sibling, then a
  // read-only check that a newer-or-equal reply hasn't ALREADY been sent (the
  // completion-window race). Both are skipped for exempt jobs (payment link /
  // brief analysis), which must always deliver. Crucially the marker is advanced
  // only AFTER the send below, so a transient send failure still retries.
  if (!isExemptFromStaleGuards(data) && (await isJobSuperseded(data, job.id))) {
    await markJob(job.id, DelayedJobStatus.superseded);
    return;
  }
  if (!isExemptFromStaleGuards(data) && (await isReplyAlreadySent(data.leadId, data.generatedAt))) {
    await markJob(job.id, DelayedJobStatus.superseded);
    return;
  }

  const aiSettings = await getAiSettings().catch(() => null);

  // Humanized delivery (spec §16-§18): read receipt, then a live typing loop +
  // meaning-based chunks with a per-chunk stale guard.
  const result = await sendHumanizedReply({ job, text, aiSettings });

  if (result.aborted && result.sentChunks.length === 0) {
    // Nothing went out — a newer client message superseded the reply before the
    // first chunk. The marker is untouched, so a genuinely needed retry works.
    await markJob(job.id, DelayedJobStatus.superseded);
    await recordHumanizerEvent({
      leadId: data.leadId,
      type: 'humanizer_aborted',
      payload: { jobId: job.id, scenario: result.scenario, purpose: result.purpose, sentChunks: 0 },
    });
    return;
  }

  // At least one chunk was delivered. Advance the marker NOW (after the send,
  // before the history write) so a BullMQ retry of THIS job — e.g. if the row
  // insert below throws — cannot re-deliver a duplicate; a mid-stream send
  // FAILURE (a throw before this point) leaves the marker untouched so the retry
  // completes the reply. Exempt jobs skip the marker check, so a rare duplicate
  // of an idempotent payment link / brief разбор is accepted over a silent drop.
  await advanceReplyMarker(data.leadId, data.generatedAt);

  // Persist what actually went out (the full text, or the partial on an abort).
  const deliveredText = result.aborted ? result.sentChunks.join('\n\n') : text;
  await prisma.conversationMessage.create({
    data: {
      leadId: data.leadId,
      role: MessageRole.assistant,
      text: deliveredText,
      chatId: data.chatId,
      businessConnectionId: data.businessConnectionId,
      // "Two checks" (spec §10): a delivered outbound message. Telegram Business
      // gives no external read receipt, so we mark delivered on successful send.
      status: MessageStatus.delivered,
      deliveredAt: new Date(),
      rawJson: {
        humanizer: {
          chunks: result.sentChunks.length,
          totalChunks: result.totalChunks,
          scenario: result.scenario,
          purpose: result.purpose,
          aborted: result.aborted,
        },
      } as any,
    },
  });
  await prisma.lead.update({ where: { id: data.leadId }, data: { lastAssistantAt: new Date() } });
  await prisma.delayedJobLog.updateMany({ where: { jobId: job.id }, data: { status: DelayedJobStatus.sent } });

  if (result.aborted) {
    await recordHumanizerEvent({
      leadId: data.leadId,
      type: 'humanizer_aborted',
      payload: { jobId: job.id, scenario: result.scenario, purpose: result.purpose, sentChunks: result.sentChunks.length },
    });
    return;
  }

  // A follow-up reminder actually reached the client — record it so the per-lead
  // cap counts DELIVERED reminders (an armed-then-cancelled reminder must not burn
  // the budget). A follow-up never arms another follow-up.
  if (data.purpose === 'follow_up') {
    await recordHumanizerEvent({ leadId: data.leadId, type: 'humanizer_follow_up_sent', payload: { jobId: job.id } });
    return;
  }

  // Follow-up after silence (spec §20): arm a reminder after a complete reply.
  // A follow-up never arms another follow-up (handled by the early return above).
  // Any new client message cancels the armed reminder.
  await scheduleFollowUpAfterAssistantReply(
    {
      leadId: data.leadId,
      chatId: data.chatId,
      businessConnectionId: data.businessConnectionId,
      config: buildHumanizerConfig(aiSettings),
      sourcePurpose: result.purpose,
    },
    { schedule: (req) => scheduleOutboundMessage(req) },
  ).catch(() => undefined);
}

export function startWorkers(): Worker<OutboundJobData> {
  const worker = new Worker<OutboundJobData>(OUTBOUND_QUEUE_NAME, processOutboundJob, {
    connection: createRedisConnection() as unknown as ConnectionOptions,
    concurrency: 5,
  });

  worker.on('failed', (job, error) => {
    void prisma.delayedJobLog.updateMany({
      where: { jobId: job?.id },
      data: { status: DelayedJobStatus.failed },
    });
    void notifyAdmin(`Outbound job failed: ${error.message}`).catch(() => undefined);
  });

  return worker;
}
