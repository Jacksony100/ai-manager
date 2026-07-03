import { describe, expect, it } from 'vitest';
import { shouldAbortHumanizedSend } from '../src/agent/humanizer';

/**
 * Stale guard (spec §17, §29.5). A newer client message / human takeover aborts;
 * payment (and protected purposes) never abort.
 */
function fakePrisma(opts: { status?: string | null; newerMessage?: boolean } = {}) {
  return {
    lead: {
      findUnique: async () => (opts.status === null ? null : { status: opts.status ?? 'qualifying' }),
    },
    conversationMessage: {
      findFirst: async () => (opts.newerMessage ? { id: 'm_new' } : null),
    },
  } as any;
}

const base = {
  leadId: 'lead_1',
  chatId: '1',
  businessConnectionId: 'b',
  generatedAt: new Date('2026-07-03T10:00:00Z').toISOString(),
  kind: 'generate' as const,
};

describe('shouldAbortHumanizedSend', () => {
  it('aborts when a newer client message arrived after generation', async () => {
    expect(await shouldAbortHumanizedSend(base, { prisma: fakePrisma({ newerMessage: true }) })).toBe(true);
  });

  it('aborts on human takeover or a blocked lead', async () => {
    expect(await shouldAbortHumanizedSend(base, { prisma: fakePrisma({ status: 'human_takeover' }) })).toBe(true);
    expect(await shouldAbortHumanizedSend(base, { prisma: fakePrisma({ status: 'blocked' }) })).toBe(true);
  });

  it('aborts when the lead disappeared', async () => {
    expect(await shouldAbortHumanizedSend(base, { prisma: fakePrisma({ status: null }) })).toBe(true);
  });

  it('does not abort a healthy lead with no newer message', async () => {
    expect(await shouldAbortHumanizedSend(base, { prisma: fakePrisma() })).toBe(false);
  });

  it('never aborts a payment job, even with a newer message', async () => {
    expect(
      await shouldAbortHumanizedSend({ ...base, kind: 'payment' }, { prisma: fakePrisma({ newerMessage: true }) }),
    ).toBe(false);
  });

  it('never aborts a protected purpose (payment)', async () => {
    expect(
      await shouldAbortHumanizedSend({ ...base, kind: 'fixed', purpose: 'payment' }, { prisma: fakePrisma({ newerMessage: true }) }),
    ).toBe(false);
  });

  it('honors an injected isSuperseded check', async () => {
    expect(
      await shouldAbortHumanizedSend(base, { prisma: fakePrisma(), isSuperseded: async () => true }),
    ).toBe(true);
  });
});
