import { LeadStatus } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { notifyHumanApproval, notifyHumanNeeded, notifyNewLead } from '../admin/adminNotifier';
import { scheduleOutboundMessage, cancelPendingFollowUps } from '../queues/messageQueue';
import { canAutoreply } from './policy';
import { evaluateAiGate, stageForIntent } from './aiGate';
import {
  getAiSettings,
  getBriefSettings,
  getPaymentSettings,
  getPortfolioSettings,
  getUrgentSettings,
  availablePaymentMethods,
} from '../settings/settingsService';
import { sendBriefToConversation, shouldSendBrief } from './brief/briefService';
import { detectChosenMethod, renderPaymentDetails } from '../payments/paymentMethods';
import { getTemplateBody } from '../settings/templates';
import { buildOffTopicReply } from './offTopic';
import { findRelevantCases, buildPortfolioReply, deriveServiceTags } from '../portfolio/portfolioService';
import { detectUrgency } from './urgentDetector';
import { recordUrgentAlert } from './urgentService';
import { extractLeadSignals } from './signals/signalExtractor';
import { loadLeadProfile, updateLeadProfile } from './profile/leadProfileService';
import { buildDialogActionPlan } from './orchestrator/dialogOrchestrator';
import {
  classifyMessage,
  HANDOFF_RESPONSE,
  identityResponseFor,
  IDENTITY_INTENTS,
  MODEL_QUESTION_RESPONSE,
  type ClassificationResult,
} from './classifier';

export interface InboundBusinessMessageInput {
  leadId: string;
  conversationMessageId: string;
  isNewLead: boolean;
  chatId: string;
  chatType: string;
  businessConnectionId: string;
  telegramUserId: string | null;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  text: string;
  telegramMessageId: number;
}

function clientName(input: Pick<InboundBusinessMessageInput, 'firstName' | 'lastName' | 'username'>): string {
  const name = [input.firstName, input.lastName].filter(Boolean).join(' ').trim();
  return name || (input.username ? `@${input.username}` : 'без имени');
}

async function recentInboundCount(leadId: string): Promise<number> {
  const since = new Date(Date.now() - 60_000);
  return prisma.conversationMessage.count({
    where: { leadId, role: 'user', createdAt: { gte: since } },
  });
}

// Complex-project signals that make a brief worthwhile (spec §1.2).
const COMPLEX_PROJECT =
  /сайт\s+под\s+ключ|интернет-?магазин|\bcrm\b|срм|админ-?панел|личн\w*\s+кабинет|mini ?app|мини-?апп|\bai\b|нейросет|интеграц|редизайн|роли\s+пользовател|с\s+оплат|личный\s+кабинет|телеграм-?бот/i;

async function countCollectedBriefFields(leadId: string): Promise<number> {
  const brief = await prisma.brief.findUnique({ where: { leadId } }).catch(() => null);
  if (!brief) return 0;
  const fields = [
    brief.niche,
    brief.task,
    brief.websiteOrSocials,
    brief.problem,
    brief.desiredResult,
    brief.timeline,
    brief.budget,
    brief.decisionMaker,
  ];
  return fields.filter((f) => typeof f === 'string' && f.trim().length > 0).length;
}

/**
 * Offer / auto-send the development brief when the client shows real intent
 * (asking for an estimate, ready to start, or a complex project) — spec §1.2.
 * Guarded: once per conversation, only when brief settings enable it. Returns
 * true when it handled the turn (a brief was sent or a suggestion scheduled).
 */
async function maybeOfferBrief(
  input: InboundBusinessMessageInput,
  classification: ClassificationResult,
  recentInboundCount: number,
): Promise<boolean> {
  const settings = await getBriefSettings().catch(() => null);
  if (!settings?.enabled || settings.autoSendMode === 'off') return false;

  const estimateRequested =
    classification.intent === 'price_question' ||
    /смет|скольк\w*\s+(?:стоит|стоить|будет)|сколько\s+это|цен[аеуы]|стоимость|прайс/i.test(input.text);
  const clientReadyToStart =
    /готов\w*\s+(?:начать|стартова|к\s+работе)|давайте\s+(?:начн|старт)|можем\s+начать|хочу\s+начать/i.test(input.text);
  const projectIsComplex = COMPLEX_PROJECT.test(input.text);
  if (!estimateRequested && !clientReadyToStart && !projectIsComplex) return false;

  // Only once per conversation.
  const already = await prisma.briefRequest
    .findFirst({
      where: {
        conversationId: input.chatId,
        status: { in: ['suggested', 'sent', 'uploaded', 'parsing', 'parsed', 'empty', 'reviewed'] },
      },
    })
    .catch(() => null);
  if (already) return false;

  const collectedFieldsCount = await countCollectedBriefFields(input.leadId);
  const decision = shouldSendBrief({
    settings,
    collectedFieldsCount,
    estimateRequested,
    clientReadyToStart,
    projectIsComplex,
  });

  if (decision.send) {
    const result = await sendBriefToConversation({
      conversationId: input.chatId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      leadId: input.leadId,
      replyToMessageId: input.telegramMessageId,
    }).catch(() => null);
    if (result?.ok) return true;
    // Auto-send failed (e.g. no active template). Record a guard row + event so
    // we don't re-attempt the send on every subsequent qualifying message, and
    // fall through to a normal reply this turn.
    await prisma.briefRequest
      .create({ data: { conversationId: input.chatId, leadId: input.leadId, status: 'suggested' } })
      .catch(() => undefined);
    await prisma.botEvent
      .create({
        data: {
          leadId: input.leadId,
          type: 'brief_send_failed',
          payload: { reason: result?.ok === false ? result.reason : 'unknown' } as any,
        },
      })
      .catch(() => undefined);
    return false;
  }
  if (decision.suggest) {
    await scheduleOutboundMessage({
      kind: 'fixed',
      leadId: input.leadId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      text: await getTemplateBody('brief_suggest'),
      replyToMessageId: input.telegramMessageId,
      latestUserMessageId: input.conversationMessageId,
      delayBucket: 'quick',
      purpose: 'fixed_reply',
      scenario: 'brief_suggest',
      recentInboundCount,
    });
    await prisma.briefRequest
      .create({ data: { conversationId: input.chatId, leadId: input.leadId, status: 'suggested' } })
      .catch(() => undefined);
    return true;
  }
  return false;
}

function identitySensitiveReply(input: InboundBusinessMessageInput, intent: string): string {
  // "ты бот?/ты менеджер?" → honest assistant answer; model/prompt questions → tech deflection.
  return intent === 'identity_sensitive' ? identityResponseFor(input.text) : MODEL_QUESTION_RESPONSE;
}

async function routeIdentitySensitive(
  input: InboundBusinessMessageInput,
  classification: ClassificationResult,
  recentInboundCount: number,
): Promise<void> {
  const reply = identitySensitiveReply(input, classification.intent);

  if (env.ADMIN_APPROVAL_FOR_IDENTITY_QUESTIONS) {
    const approval = await prisma.humanApproval.create({
      data: {
        leadId: input.leadId,
        type: 'identity_sensitive',
        question: input.text,
        proposedResponse: reply,
        rawJson: classification as any,
      },
    });
    await prisma.lead.update({
      where: { id: input.leadId },
      data: { status: LeadStatus.human_needed },
    });
    await notifyHumanApproval({
      approvalId: approval.id,
      leadId: input.leadId,
      client: clientName(input),
      question: input.text,
    });
    return;
  }

  await scheduleOutboundMessage({
    kind: 'fixed',
    leadId: input.leadId,
    chatId: input.chatId,
    businessConnectionId: input.businessConnectionId,
    text: reply,
    replyToMessageId: input.telegramMessageId,
    latestUserMessageId: input.conversationMessageId,
    delayBucket: 'quick',
    recentInboundCount,
  });
}

export async function handleInboundBusinessMessage(
  input: InboundBusinessMessageInput,
): Promise<{ scheduled: boolean; intent?: string }> {
  const [lead, accountConnection, burstCount, lastAdmin, aiSettings] = await Promise.all([
    prisma.lead.findUnique({ where: { id: input.leadId } }),
    prisma.accountConnection.findUnique({
      where: { businessConnectionId: input.businessConnectionId },
    }),
    recentInboundCount(input.leadId),
    prisma.conversationMessage.findFirst({
      where: { leadId: input.leadId, role: 'admin' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    getAiSettings().catch(() => null),
  ]);

  if (!lead) return { scheduled: false };

  // A new client message cancels any pending follow-up reminder (spec §20.4).
  // Runs regardless of policy/gate — the client re-engaging is what matters.
  await cancelPendingFollowUps(input.chatId, input.businessConnectionId).catch(() => undefined);

  const policy = canAutoreply({
    chatType: input.chatType,
    businessConnectionId: input.businessConnectionId,
    leadStatus: lead.status,
    text: input.text,
    recentInboundCount: burstCount,
    accountConnection,
  });

  if (!policy.allowed) {
    await prisma.botEvent.create({
      data: {
        leadId: input.leadId,
        type: 'autoreply_blocked',
        payload: { reason: policy.reason },
      },
    });
    return { scheduled: false };
  }

  // Settings-driven gate: AI mode (off/draft/auto), working hours, human takeover.
  if (aiSettings) {
    const gate = evaluateAiGate(aiSettings, { now: new Date(), lastAdminAt: lastAdmin?.createdAt ?? null });
    if (!gate.allowed) {
      await prisma.botEvent.create({
        data: { leadId: input.leadId, type: 'autoreply_blocked', payload: { reason: gate.reason, draftOnly: gate.draftOnly ?? false } },
      });
      return { scheduled: false, intent: 'gated' };
    }
  }

  // Recent context so a short reply ("около 250", "да", a budget) isn't
  // mis-classified as off-topic mid-conversation.
  const contextRows = (await prisma.conversationMessage.findMany({
    where: {
      leadId: input.leadId,
      role: { in: ['user', 'assistant', 'admin'] },
      id: { not: input.conversationMessageId },
    },
    orderBy: { createdAt: 'desc' },
    take: 12,
    select: { role: true, text: true, createdAt: true },
  })) as Array<{ role: string; text: string; createdAt: Date }>;
  contextRows.reverse(); // chronological
  const contextHistory = contextRows
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-6)
    .map((m) => ({ role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const), text: m.text }));

  const classification = await classifyMessage(input.text, { history: contextHistory });

  await prisma.conversationMessage.update({
    where: { id: input.conversationMessageId },
    data: { intent: classification.intent },
  });
  const nextStage = stageForIntent(classification.intent);
  await prisma.lead.update({
    where: { id: input.leadId },
    data: {
      lastIntent: classification.intent,
      status: lead.status === LeadStatus.new ? LeadStatus.qualifying : lead.status,
      ...(nextStage ? { stage: nextStage } : {}),
    },
  });

  // Sales Brain (roadmap §1-§3): extract signals, update the cumulative lead
  // profile (which the worker injects into generation so the bot won't re-ask a
  // known field), and record an action plan for observability. Non-fatal — the
  // deterministic routing below is unchanged. Skipped for spam.
  if (classification.shouldReply && classification.intent !== 'spam') {
    try {
      const existingProfile = await loadLeadProfile(input.leadId);
      const signals = extractLeadSignals({
        text: input.text,
        intent: classification.intent,
        knownFields: existingProfile.conversation.doNotRepeat,
      });
      const profile = await updateLeadProfile({
        leadId: input.leadId,
        text: input.text,
        signals,
        intent: classification.intent,
      });
      const plan = buildDialogActionPlan({
        leadId: input.leadId,
        intent: classification.intent,
        profile,
        signals,
        isNewLead: input.isNewLead,
      });
      await prisma.botEvent
        .create({
          data: {
            leadId: input.leadId,
            type: 'dialog_action_plan',
            payload: { stage: plan.stage, actions: plan.actions.map((a) => a.type), scenario: plan.humanizer.scenario } as any,
          },
        })
        .catch(() => undefined);
    } catch {
      // Signals/profile/plan are advisory; never block the reply on them.
    }
  }

  if (input.isNewLead && classification.allowedTopic) {
    await notifyNewLead({
      leadId: input.leadId,
      client: clientName(input),
      username: input.username,
      message: input.text,
      intent: classification.intent,
    });
  }

  // Urgent intervention detection (spec §10–§12). Runs before reply routing so a
  // critical alert can pause the autopilot and hand the client off to the owner.
  const urgentSettings = await getUrgentSettings().catch(() => null);
  if (urgentSettings?.urgentNotificationsEnabled) {
    const urgency = detectUrgency({
      text: input.text,
      classification,
      recentMessages: contextRows,
      settings: urgentSettings,
    });
    if (urgency.urgent) {
      await recordUrgentAlert({
        urgency,
        settings: urgentSettings,
        leadId: input.leadId,
        messageId: input.conversationMessageId,
        clientName: clientName(input),
        messagePreview: input.text,
      }).catch(() => null);

      if (urgency.shouldPauseAutopilot) {
        await prisma.lead.update({
          where: { id: input.leadId },
          data: { status: LeadStatus.human_needed },
        });
        if (urgentSettings.urgentSendClientHandoffMessage) {
          const handoffKey =
            urgency.trigger === 'payment_issue' || urgency.trigger === 'receipt_mismatch'
              ? 'urgent_payment_handoff'
              : 'urgent_client_handoff';
          await scheduleOutboundMessage({
            kind: 'fixed',
            leadId: input.leadId,
            chatId: input.chatId,
            businessConnectionId: input.businessConnectionId,
            text: await getTemplateBody(handoffKey),
            replyToMessageId: input.telegramMessageId,
            latestUserMessageId: input.conversationMessageId,
            delayBucket: 'quick',
            purpose: 'handoff',
            recentInboundCount: burstCount,
          });
          return { scheduled: true, intent: classification.intent };
        }
        return { scheduled: false, intent: classification.intent };
      }
    }
  }

  if (!classification.shouldReply) {
    // Only spam is dropped silently. Everything else the classifier flags as
    // "no reply" (off-topic, politics, provocative/weird questions) still gets a
    // short joke + bridge — the bot must NEVER fall silent (owner's rule: it
    // reads as dead/robotic to the client).
    if (classification.intent === 'spam') {
      await prisma.botEvent.create({
        data: { leadId: input.leadId, type: 'no_reply', payload: classification as any },
      });
      return { scheduled: false, intent: classification.intent };
    }
    const reply = await buildOffTopicReply(input.text);
    await scheduleOutboundMessage({
      kind: 'fixed',
      leadId: input.leadId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      text: reply,
      replyToMessageId: input.telegramMessageId,
      latestUserMessageId: input.conversationMessageId,
      delayBucket: 'offtopic',
      recentInboundCount: burstCount,
    });
    return { scheduled: true, intent: 'off_topic' };
  }

  // In first-person mode the bot answers "ты бот?/ты менеджер?" itself (persona
  // handles it); only model/prompt questions still get the tech deflection.
  const skipIdentityDeflection =
    env.BOT_IDENTITY_MODE === 'owner' && classification.intent === 'identity_sensitive';
  if (IDENTITY_INTENTS.has(classification.intent) && !skipIdentityDeflection) {
    await routeIdentitySensitive(input, classification, burstCount);
    return {
      scheduled: !env.ADMIN_APPROVAL_FOR_IDENTITY_QUESTIONS,
      intent: classification.intent,
    };
  }

  // Portfolio / cases request (spec §8). Answered with a fixed message so it
  // bypasses the generic generate path and never live-fetches the site.
  if (classification.intent === 'portfolio_request') {
    const portfolio = await getPortfolioSettings().catch(() => null);
    let reply: string;
    if (!portfolio || !portfolio.portfolioEnabled) {
      // Disabled → only a neutral public link (no case-telling).
      reply = await getTemplateBody('portfolio_link', {
        portfolio_url: portfolio?.portfolioSourceUrl || 'https://example.com/',
      });
    } else {
      const tags = deriveServiceTags(input.text);
      const nicheKnown = tags.length > 0;
      const shouldPickCases =
        portfolio.portfolioReplyMode === 'relevant_cases_and_link' &&
        (!portfolio.portfolioAskNicheBeforeCases || nicheKnown);
      const cases = shouldPickCases
        ? await findRelevantCases({
            text: input.text,
            serviceTags: tags,
            limit: portfolio.portfolioMaxCasesInReply,
            includePrivate: portfolio.portfolioIncludePrivateCases,
          }).catch(() => [])
        : [];
      reply = buildPortfolioReply({ settings: portfolio, cases, nicheKnown });
    }
    await scheduleOutboundMessage({
      kind: 'fixed',
      leadId: input.leadId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      text: reply,
      replyToMessageId: input.telegramMessageId,
      latestUserMessageId: input.conversationMessageId,
      delayBucket: 'quick',
      recentInboundCount: burstCount,
    });
    return { scheduled: true, intent: classification.intent };
  }

  if (classification.intent === 'off_topic') {
    // Soft answer-and-bridge (spec §8). Computed here and sent as a fixed message
    // so it bypasses the validator's off-topic redirect (which would strip it).
    const reply = await buildOffTopicReply(input.text);
    await scheduleOutboundMessage({
      kind: 'fixed',
      leadId: input.leadId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      text: reply,
      replyToMessageId: input.telegramMessageId,
      latestUserMessageId: input.conversationMessageId,
      delayBucket: 'offtopic',
      recentInboundCount: burstCount,
    });
    return { scheduled: true, intent: classification.intent };
  }

  if (classification.intent === 'human_needed' || classification.intent === 'unsafe') {
    await prisma.lead.update({
      where: { id: input.leadId },
      data: { status: LeadStatus.human_needed },
    });
    await notifyHumanNeeded({
      leadId: input.leadId,
      client: clientName(input),
      reason: classification.reason,
      message: input.text,
    });
    if (classification.intent === 'human_needed') {
      await scheduleOutboundMessage({
        kind: 'fixed',
        leadId: input.leadId,
        chatId: input.chatId,
        businessConnectionId: input.businessConnectionId,
        text: HANDOFF_RESPONSE,
        replyToMessageId: input.telegramMessageId,
        latestUserMessageId: input.conversationMessageId,
        delayBucket: 'complex',
        purpose: 'handoff',
        recentInboundCount: burstCount,
      });
      return { scheduled: true, intent: classification.intent };
    }
    return { scheduled: false, intent: classification.intent };
  }

  // Payment-method selection (spec §5): once a payment has been offered and the
  // client picks a transfer/SBP method, send the requisites + ask for a receipt
  // and mark the lead as awaiting a receipt (which arms the receipt ingest path).
  // ЮKassa / "давай ссылку" is left to the payment_ready branch below.
  const paymentOffered =
    classification.intent === 'payment_ready' ||
    contextHistory.some(
      (m) => m.role === 'assistant' && /оплат|перевод|юkassa|юкасса|сбп|реквизит|ссылк/i.test(m.text),
    );
  if (paymentOffered) {
    const paymentSettings = await getPaymentSettings().catch(() => null);
    if (paymentSettings) {
      const methods = availablePaymentMethods(paymentSettings);
      const chosen = detectChosenMethod(input.text, methods);
      if (chosen === 'bank_transfer' || chosen === 'sbp_transfer') {
        const details = renderPaymentDetails(paymentSettings, methods);
        const text = await getTemplateBody('payment_transfer', { payment_details: details });
        await prisma.lead.update({
          where: { id: input.leadId },
          data: { paymentMethod: chosen, stage: 'payment_pending' },
        });
        await scheduleOutboundMessage({
          kind: 'fixed',
          leadId: input.leadId,
          chatId: input.chatId,
          businessConnectionId: input.businessConnectionId,
          text,
          replyToMessageId: input.telegramMessageId,
          latestUserMessageId: input.conversationMessageId,
          delayBucket: 'payment',
          purpose: 'fixed_reply',
          scenario: 'payment_transfer',
          recentInboundCount: burstCount,
        });
        return { scheduled: true, intent: 'payment_method_selection' };
      }
    }
  }

  if (classification.intent === 'payment_ready') {
    await scheduleOutboundMessage({
      kind: 'payment',
      leadId: input.leadId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      replyToMessageId: input.telegramMessageId,
      latestUserMessageId: input.conversationMessageId,
      delayBucket: 'payment',
      purpose: 'payment',
      scenario: 'payment',
      recentInboundCount: burstCount,
      classification,
    });
    return { scheduled: true, intent: classification.intent };
  }

  // Development brief: offer/auto-send it when the client shows real intent
  // (estimate / ready-to-start / complex project) — spec §1.2. Handles the turn
  // itself when it fires, so we don't also send a generic reply.
  if (await maybeOfferBrief(input, classification, burstCount).catch(() => false)) {
    return { scheduled: true, intent: 'brief_offer' };
  }

  await scheduleOutboundMessage({
    kind: 'generate',
    leadId: input.leadId,
    chatId: input.chatId,
    businessConnectionId: input.businessConnectionId,
    replyToMessageId: input.telegramMessageId,
    latestUserMessageId: input.conversationMessageId,
    delayBucket:
      classification.suggestedDelayBucket === 'offtopic'
        ? 'offtopic'
        : classification.suggestedDelayBucket,
    purpose: 'reply',
    recentInboundCount: burstCount,
    classification,
  });

  return { scheduled: true, intent: classification.intent };
}
