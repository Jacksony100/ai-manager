import { describe, expect, it } from 'vitest';
import { AiManagerSettingsSchema } from '../src/settings/settingsService';
import { evaluateAiGate, isWithinWorkingHours, stageForIntent } from '../src/agent/aiGate';

function ai(overrides: Record<string, unknown> = {}) {
  return AiManagerSettingsSchema.parse(overrides);
}

describe('evaluateAiGate (spec §7, §9)', () => {
  it('blocks when disabled or mode off', () => {
    expect(evaluateAiGate(ai({ enabled: false }), { now: new Date() }).allowed).toBe(false);
    expect(evaluateAiGate(ai({ mode: 'off' }), { now: new Date() }).reason).toBe('ai_mode_off');
  });

  it('draft mode does not auto-send', () => {
    const r = evaluateAiGate(ai({ mode: 'draft' }), { now: new Date() });
    expect(r.allowed).toBe(false);
    expect(r.draftOnly).toBe(true);
  });

  it('spec §15.12: human takeover pauses autoreplies for the configured window', () => {
    const now = new Date('2026-07-02T12:00:00Z');
    const lastAdminAt = new Date('2026-07-02T11:30:00Z'); // 30 min ago
    const blocked = evaluateAiGate(ai({ pauseWhenHumanJoined: true, humanTakeoverMinutes: 60 }), { now, lastAdminAt });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('human_recently_replied');

    const allowed = evaluateAiGate(ai({ pauseWhenHumanJoined: true, humanTakeoverMinutes: 20 }), { now, lastAdminAt });
    expect(allowed.allowed).toBe(true);
  });

  it('after-hours silent mode blocks outside the window', () => {
    const settings = ai({
      workingHoursEnabled: true,
      workingHoursTimezone: 'UTC',
      workingHoursStart: '10:00',
      workingHoursEnd: '18:00',
      afterHoursMode: 'silent',
    });
    const night = new Date('2026-07-02T22:00:00Z');
    expect(evaluateAiGate(settings, { now: night }).reason).toBe('after_hours_silent');
    const day = new Date('2026-07-02T12:00:00Z');
    expect(evaluateAiGate(settings, { now: day }).allowed).toBe(true);
  });
});

describe('isWithinWorkingHours', () => {
  it('handles a window that wraps past midnight', () => {
    const s = ai({ workingHoursEnabled: true, workingHoursTimezone: 'UTC', workingHoursStart: '22:00', workingHoursEnd: '06:00' });
    expect(isWithinWorkingHours(s, new Date('2026-07-02T23:00:00Z'))).toBe(true);
    expect(isWithinWorkingHours(s, new Date('2026-07-02T12:00:00Z'))).toBe(false);
  });
});

describe('stageForIntent', () => {
  it('maps intents to funnel stages', () => {
    expect(stageForIntent('payment_ready')).toBe('payment_offer');
    expect(stageForIntent('price_question')).toBe('needs_analysis');
    expect(stageForIntent('unknown')).toBeNull();
  });
});
