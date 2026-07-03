import { describe, expect, it, vi } from 'vitest';
import {
  buildHumanizerConfig,
  followUpTemplateKey,
  isFollowUpEligible,
  scheduleFollowUpAfterAssistantReply,
  shouldSkipStaleFollowUp,
} from '../src/agent/humanizer';

/**
 * Follow-up after silence (spec §20, §29). Scheduling honors eligibility + the
 * per-lead cap; the worker-level guard skips a reminder when the lead re-engaged.
 */
function fakePrisma(opts: { status?: string; stage?: string; sentCount?: number; newerMessage?: boolean } = {}) {
  const events: any[] = [];
  return {
    events,
    lead: { findUnique: async () => ({ status: opts.status ?? 'qualifying', stage: opts.stage ?? 'qualification' }) },
    botEvent: {
      // The cap counts DELIVERED reminders (humanizer_follow_up_sent), NOT armed ones.
      count: async ({ where }: any) => (where?.type === 'humanizer_follow_up_sent' ? opts.sentCount ?? 0 : 0),
      create: async ({ data }: any) => {
        events.push(data);
        return data;
      },
    },
    conversationMessage: { findFirst: async () => (opts.newerMessage ? { id: 'm' } : null) },
  } as any;
}

const config = buildHumanizerConfig(null);
const input = {
  leadId: 'lead_1',
  chatId: '1',
  businessConnectionId: 'b',
  config,
  nowIso: new Date('2026-07-03T10:00:00Z').toISOString(),
};
const stubTemplate = { getTemplateBody: (async (key: string) => `T_${key}`) as any };

describe('scheduleFollowUpAfterAssistantReply', () => {
  it('schedules a reminder for an eligible lead under the cap', async () => {
    const schedule = vi.fn(async () => 'job_1');
    const prisma = fakePrisma({ status: 'qualifying', sentCount: 0 });
    const ok = await scheduleFollowUpAfterAssistantReply(input, { prisma, schedule, ...stubTemplate });
    expect(ok).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(1);
    const req = schedule.mock.calls[0][0] as any;
    expect(req.purpose).toBe('follow_up');
    expect(req.customDelayMs).toBe(config.followUpDelayMinutes * 60_000);
    expect(prisma.events.some((e) => e.type === 'humanizer_follow_up_scheduled')).toBe(true);
  });

  it('does not schedule for an ineligible status', async () => {
    const schedule = vi.fn(async () => 'job');
    const ok = await scheduleFollowUpAfterAssistantReply(input, {
      prisma: fakePrisma({ status: 'paid' }),
      schedule,
      ...stubTemplate,
    });
    expect(ok).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
  });

  it('respects the per-lead cap on DELIVERED reminders', async () => {
    const schedule = vi.fn(async () => 'job');
    const ok = await scheduleFollowUpAfterAssistantReply(input, {
      prisma: fakePrisma({ status: 'qualifying', sentCount: config.followUpMaxPerLead }),
      schedule,
      ...stubTemplate,
    });
    expect(ok).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
  });

  it('still arms when reminders were armed-then-cancelled (0 delivered) — the fix', async () => {
    // Even if many follow-ups were armed and cancelled earlier, sentCount is 0,
    // so the lead is NOT permanently locked out of reminders.
    const schedule = vi.fn(async () => 'job');
    const ok = await scheduleFollowUpAfterAssistantReply(input, {
      prisma: fakePrisma({ status: 'qualifying', sentCount: 0 }),
      schedule,
      ...stubTemplate,
    });
    expect(ok).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  it('never follows up a follow-up itself', async () => {
    const schedule = vi.fn(async () => 'job');
    const ok = await scheduleFollowUpAfterAssistantReply(
      { ...input, sourcePurpose: 'follow_up' },
      { prisma: fakePrisma({ status: 'qualifying' }), schedule, ...stubTemplate },
    );
    expect(ok).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
  });
});

describe('shouldSkipStaleFollowUp', () => {
  it('skips when the lead already re-engaged after the anchor', async () => {
    const skip = await shouldSkipStaleFollowUp(
      { leadId: 'l', followUpAnchorAt: input.nowIso },
      { prisma: fakePrisma({ status: 'qualifying', newerMessage: true }) },
    );
    expect(skip).toBe(true);
  });

  it('does not skip a still-eligible, still-quiet lead', async () => {
    const skip = await shouldSkipStaleFollowUp(
      { leadId: 'l', followUpAnchorAt: input.nowIso },
      { prisma: fakePrisma({ status: 'qualifying', newerMessage: false }) },
    );
    expect(skip).toBe(false);
  });

  it('skips when the lead left an eligible state', async () => {
    const skip = await shouldSkipStaleFollowUp({ leadId: 'l' }, { prisma: fakePrisma({ status: 'paid' }) });
    expect(skip).toBe(true);
  });
});

describe('follow-up pure helpers', () => {
  it('maps status/stage to the right template', () => {
    expect(followUpTemplateKey({ status: 'payment_sent' })).toBe('follow_up_payment');
    expect(followUpTemplateKey({ status: 'offer_ready' })).toBe('follow_up_offer');
    expect(followUpTemplateKey({ status: 'brief_ready' })).toBe('follow_up_brief');
    expect(followUpTemplateKey({ status: 'qualifying' })).toBe('follow_up_qualification');
    expect(followUpTemplateKey({ status: 'qualifying', stage: 'payment_pending' })).toBe('follow_up_payment');
  });

  it('eligibility excludes terminal / handoff states', () => {
    expect(isFollowUpEligible({ status: 'qualifying' })).toBe(true);
    expect(isFollowUpEligible({ status: 'paid' })).toBe(false);
    expect(isFollowUpEligible({ status: 'human_needed' })).toBe(false);
    expect(isFollowUpEligible({ status: 'new' })).toBe(false);
  });
});
