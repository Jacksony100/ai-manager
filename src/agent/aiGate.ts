import type { AiManagerSettings } from '../settings/settingsService';

/**
 * Settings-driven autoreply gate (spec §7, §9, §11): AI mode (off/draft/auto),
 * working hours + after-hours behavior, and the human-takeover pause. Pure and
 * fully testable — inboundHandler feeds it `now` and the last admin-reply time.
 */

export interface AiGateContext {
  now: Date;
  /** When a human (admin) last replied to this lead, if ever. */
  lastAdminAt?: Date | null;
}

export interface AiGateResult {
  allowed: boolean;
  reason?: string;
  /** True when the reply should be prepared as a draft, not auto-sent. */
  draftOnly?: boolean;
}

function parseHm(hm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!match) return 0;
  return Math.min(23, Number(match[1])) * 60 + Math.min(59, Number(match[2]));
}

/** Minutes-since-midnight of `date` in the given IANA timezone. */
export function minutesInTimeZone(date: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return (hour % 24) * 60 + minute;
  } catch {
    // Unknown timezone → fall back to UTC.
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
}

/** Whether `date` falls inside the working window (handles windows past midnight). */
export function isWithinWorkingHours(settings: AiManagerSettings, date: Date): boolean {
  if (!settings.workingHoursEnabled) return true;
  const now = minutesInTimeZone(date, settings.workingHoursTimezone);
  const start = parseHm(settings.workingHoursStart);
  const end = parseHm(settings.workingHoursEnd);
  if (start === end) return true; // 24h
  if (start < end) return now >= start && now < end;
  return now >= start || now < end; // wraps past midnight
}

export function evaluateAiGate(settings: AiManagerSettings, ctx: AiGateContext): AiGateResult {
  if (!settings.enabled) return { allowed: false, reason: 'ai_disabled' };
  if (settings.mode === 'off') return { allowed: false, reason: 'ai_mode_off' };
  if (settings.mode === 'draft') return { allowed: false, reason: 'ai_mode_draft', draftOnly: true };

  if (
    settings.pauseWhenHumanJoined &&
    ctx.lastAdminAt &&
    ctx.now.getTime() - ctx.lastAdminAt.getTime() < settings.humanTakeoverMinutes * 60_000
  ) {
    return { allowed: false, reason: 'human_recently_replied' };
  }

  if (!isWithinWorkingHours(settings, ctx.now)) {
    switch (settings.afterHoursMode) {
      case 'silent':
        return { allowed: false, reason: 'after_hours_silent' };
      case 'draft_only':
        return { allowed: false, reason: 'after_hours_draft_only', draftOnly: true };
      // auto_reply / collect_lead → proceed.
      default:
        return { allowed: true };
    }
  }

  return { allowed: true };
}

const INTENT_STAGE: Record<string, import('@prisma/client').DialogStage> = {
  business_lead: 'qualification',
  existing_client: 'qualification',
  price_question: 'needs_analysis',
  brief_answer: 'brief_collection',
  payment_ready: 'payment_offer',
};

/** Coarse funnel-stage suggestion from the classified intent (spec §4). */
export function stageForIntent(intent: string): import('@prisma/client').DialogStage | null {
  return INTENT_STAGE[intent] ?? null;
}
