/**
 * Follow-up sequencer rules (roadmap §9). Which reminder scenario a lead is in,
 * whether follow-ups are allowed, and quiet-hours. Kept independent of the
 * humanizer (no import back) so there is no module cycle. Pure.
 */

export type FollowupScenario =
  | 'qualification'
  | 'brief'
  | 'estimate'
  | 'payment'
  | 'receipt_unconfirmed'
  | 'reactivation';

export interface FollowupLead {
  status: string;
  stage?: string | null;
}

// Never follow up a paid / blocked / rejected lead, or one waiting on a human.
const BLOCKED_STATUSES = new Set(['paid', 'blocked', 'rejected', 'human_needed', 'human_takeover', 'new']);

export function isFollowupAllowed(lead: FollowupLead): boolean {
  return !BLOCKED_STATUSES.has(lead.status);
}

export function scenarioForLead(lead: FollowupLead): FollowupScenario | null {
  if (!isFollowupAllowed(lead)) return null;
  const stage = lead.stage ?? '';
  if (stage === 'receipt_review') return 'receipt_unconfirmed';
  if (lead.status === 'payment_sent' || stage === 'payment_offer' || stage === 'payment_pending' || stage === 'payment_method_selection') {
    return 'payment';
  }
  if (lead.status === 'offer_ready' || stage === 'estimate_draft') return 'estimate';
  if (lead.status === 'brief_in_progress' || lead.status === 'brief_ready' || stage === 'brief_collection') return 'brief';
  if (lead.status === 'qualifying') return 'qualification';
  return null;
}

/** Quiet hours: 23:00–09:00 in the given timezone (roadmap §9: "не писать ночью"). */
export function isQuietHours(now: Date, timezone: string): boolean {
  let hour: number;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hour12: false }).formatToParts(now);
    hour = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? `${now.getHours()}`, 10);
  } catch {
    hour = now.getHours();
  }
  return hour >= 23 || hour < 9;
}

/** ms from `now` until the next 09:00 in the timezone (to defer a night follow-up). */
export function msUntilMorning(now: Date, timezone: string): number {
  let hour = now.getHours();
  let minute = now.getMinutes();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
    hour = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? `${hour}`, 10);
    minute = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? `${minute}`, 10);
  } catch {
    /* fall back to local */
  }
  const minutesNow = hour * 60 + minute;
  const nineAm = 9 * 60;
  const deltaMin = minutesNow < nineAm ? nineAm - minutesNow : 24 * 60 - minutesNow + nineAm;
  return deltaMin * 60_000;
}
