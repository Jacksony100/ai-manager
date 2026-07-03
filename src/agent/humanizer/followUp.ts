import { prisma as defaultPrisma } from '../../db/prisma';
import { planNextFollowup } from '../followup/followupSequencer';
import { recordHumanizerEvent } from './telemetry';
import type { HumanizerConfig, OutboundPurpose } from './types';

/**
 * Follow-up after silence (spec §20). When a lead goes quiet mid-funnel the bot
 * sends 1-2 natural reminders after a few hours, then stops. Any new client
 * message cancels a pending follow-up (queue-level debounce + the worker-level
 * `shouldSkipStaleFollowUp` check here). Decoupled from the queue: the caller
 * injects the `schedule` fn so this file never imports messageQueue (no cycle).
 */

const ELIGIBLE_STATUSES: ReadonlySet<string> = new Set([
  'qualifying',
  'brief_in_progress',
  'brief_ready',
  'offer_ready',
  'payment_sent',
]);

const PAYMENT_STAGES: ReadonlySet<string> = new Set([
  'payment_offer',
  'payment_method_selection',
  'payment_pending',
  'receipt_review',
]);

export interface FollowUpLead {
  status: string;
  stage?: string | null;
}

export function isFollowUpEligible(lead: FollowUpLead): boolean {
  return ELIGIBLE_STATUSES.has(lead.status);
}

export function followUpTemplateKey(lead: FollowUpLead): string {
  if (lead.status === 'payment_sent' || (lead.stage && PAYMENT_STAGES.has(lead.stage))) return 'follow_up_payment';
  if (lead.status === 'offer_ready' || lead.stage === 'estimate_draft') return 'follow_up_offer';
  if (lead.status === 'brief_in_progress' || lead.status === 'brief_ready' || lead.stage === 'brief_collection') {
    return 'follow_up_brief';
  }
  return 'follow_up_qualification';
}

export interface FollowUpScheduleRequest {
  kind: 'fixed';
  purpose: OutboundPurpose;
  scenario: 'follow_up';
  leadId: string;
  chatId: string;
  businessConnectionId: string;
  text: string;
  delayBucket: 'quick';
  customDelayMs: number;
  followUpAnchorAt: string;
}

export interface ScheduleFollowUpInput {
  leadId: string;
  chatId: string;
  businessConnectionId: string;
  config: HumanizerConfig;
  sourcePurpose?: OutboundPurpose;
  nowIso?: string;
}

export interface FollowUpDeps {
  prisma?: typeof defaultPrisma;
  schedule: (job: FollowUpScheduleRequest) => Promise<unknown>;
}

/**
 * After a successful assistant reply, arm a follow-up if the lead is mid-funnel
 * and under the per-lead cap. Returns true when one was scheduled.
 */
export async function scheduleFollowUpAfterAssistantReply(
  input: ScheduleFollowUpInput,
  deps: FollowUpDeps,
): Promise<boolean> {
  const config = input.config;
  if (!config.followUpEnabled || config.followUpMaxPerLead <= 0) return false;
  // Never follow up a follow-up, a handoff, or a system notice.
  if (input.sourcePurpose === 'follow_up' || input.sourcePurpose === 'handoff' || input.sourcePurpose === 'system_notice') {
    return false;
  }

  const prisma = deps.prisma ?? defaultPrisma;
  const lead = await prisma.lead
    .findUnique({ where: { id: input.leadId }, select: { status: true, stage: true } })
    .catch(() => null);
  if (!lead || !isFollowUpEligible(lead)) return false;

  // Cap on DELIVERED reminders, not armed ones (review fix): a follow-up that was
  // armed then cancelled by a client reply must NOT burn the budget — otherwise a
  // few fast back-and-forths permanently disable follow-ups for the lead. The
  // worker writes humanizer_follow_up_sent only when a reminder actually goes out.
  const alreadySent = await prisma.botEvent
    .count({ where: { leadId: input.leadId, type: 'humanizer_follow_up_sent' } })
    .catch(() => config.followUpMaxPerLead); // on error, don't over-schedule
  if (alreadySent >= config.followUpMaxPerLead) return false;

  // Sequenced reminder (roadmap §9): step = how many reminders already delivered;
  // returns null when the lead is ineligible or the scenario sequence is done.
  const next = planNextFollowup({ lead, deliveredCount: alreadySent });
  if (!next) return false;

  const anchorAt = input.nowIso ?? new Date().toISOString();
  await deps.schedule({
    kind: 'fixed',
    purpose: 'follow_up',
    scenario: 'follow_up',
    leadId: input.leadId,
    chatId: input.chatId,
    businessConnectionId: input.businessConnectionId,
    text: next.text,
    delayBucket: 'quick',
    customDelayMs: config.followUpDelayMinutes * 60_000,
    followUpAnchorAt: anchorAt,
  });

  await recordHumanizerEvent(
    {
      leadId: input.leadId,
      type: 'humanizer_follow_up_scheduled',
      payload: { scenario: next.scenario, step: next.step, delayMinutes: config.followUpDelayMinutes },
    },
    { prisma },
  );
  return true;
}

export interface SkipStaleFollowUpInput {
  leadId: string;
  followUpAnchorAt?: string;
}

/**
 * Worker-level guard: skip a due follow-up if the lead already re-engaged (a
 * newer client message after the anchor) or left an eligible state. Double
 * protection alongside the queue-level cancellation on new messages.
 */
export async function shouldSkipStaleFollowUp(
  input: SkipStaleFollowUpInput,
  deps: { prisma?: typeof defaultPrisma } = {},
): Promise<boolean> {
  const prisma = deps.prisma ?? defaultPrisma;
  const lead = await prisma.lead
    .findUnique({ where: { id: input.leadId }, select: { status: true, stage: true } })
    .catch(() => null);
  if (!lead || !isFollowUpEligible(lead)) return true;

  if (input.followUpAnchorAt) {
    const anchor = new Date(input.followUpAnchorAt);
    const newer = await prisma.conversationMessage
      .findFirst({ where: { leadId: input.leadId, role: 'user', createdAt: { gt: anchor } }, select: { id: true } })
      .catch(() => null);
    if (newer) return true;
  }
  return false;
}
