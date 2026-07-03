import { describe, expect, it } from 'vitest';
import { planNextFollowup } from '../src/agent/followup/followupSequencer';
import { scenarioForLead, isQuietHours, msUntilMorning, isFollowupAllowed } from '../src/agent/followup/followupRules';
import { FOLLOWUP_SEQUENCES } from '../src/agent/followup/followupTemplates';

describe('scenarioForLead (roadmap §9)', () => {
  it('maps funnel state to a reminder scenario', () => {
    expect(scenarioForLead({ status: 'qualifying' })).toBe('qualification');
    expect(scenarioForLead({ status: 'brief_ready' })).toBe('brief');
    expect(scenarioForLead({ status: 'offer_ready' })).toBe('estimate');
    expect(scenarioForLead({ status: 'payment_sent' })).toBe('payment');
    expect(scenarioForLead({ status: 'qualifying', stage: 'receipt_review' })).toBe('receipt_unconfirmed');
  });

  it('returns null (no follow-up) for terminal / handoff states', () => {
    expect(scenarioForLead({ status: 'paid' })).toBeNull();
    expect(scenarioForLead({ status: 'human_takeover' })).toBeNull();
    expect(scenarioForLead({ status: 'blocked' })).toBeNull();
    expect(isFollowupAllowed({ status: 'paid' })).toBe(false);
  });
});

describe('planNextFollowup', () => {
  it('walks the sequence step by step, then goes quiet', () => {
    const lead = { status: 'qualifying' };
    const steps = FOLLOWUP_SEQUENCES.qualification.length;
    const first = planNextFollowup({ lead, deliveredCount: 0 });
    const second = planNextFollowup({ lead, deliveredCount: 1 });
    expect(first?.step).toBe(0);
    expect(second?.step).toBe(1);
    expect(first?.text).not.toBe(second?.text); // escalating, distinct
    expect(planNextFollowup({ lead, deliveredCount: steps })).toBeNull(); // exhausted
  });

  it('returns null for an ineligible lead', () => {
    expect(planNextFollowup({ lead: { status: 'paid' }, deliveredCount: 0 })).toBeNull();
  });

  it('no reminder message contains a long dash or markdown', () => {
    for (const seq of Object.values(FOLLOWUP_SEQUENCES)) {
      for (const msg of seq) {
        expect(msg).not.toMatch(/[—–]/);
        expect(msg).not.toContain('**');
      }
    }
  });
});

describe('quiet hours (roadmap §9)', () => {
  it('02:00 is quiet, 14:00 is not', () => {
    expect(isQuietHours(new Date('2026-07-03T02:00:00+03:00'), 'Europe/Moscow')).toBe(true);
    expect(isQuietHours(new Date('2026-07-03T14:00:00+03:00'), 'Europe/Moscow')).toBe(false);
  });

  it('defers a night reminder to a positive delay toward morning', () => {
    const delay = msUntilMorning(new Date('2026-07-03T03:00:00+03:00'), 'Europe/Moscow');
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThanOrEqual(24 * 60 * 60_000);
  });
});
