import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P0.1/P0.5 acceptance: the reply prompt must see the LAST messages of a long
 * dialog (not the first ones), and a job answering an outdated user message
 * must be detected as superseded. workers.ts uses the prisma singleton, so the
 * module is mocked at the import boundary.
 */

const findMany = vi.fn();
const findFirst = vi.fn();
const leadUpdateMany = vi.fn();
const leadFindUnique = vi.fn();

vi.mock('../src/db/prisma', () => ({
  prisma: {
    conversationMessage: {
      findMany: (...args: unknown[]) => findMany(...args),
      findFirst: (...args: unknown[]) => findFirst(...args),
    },
    lead: {
      updateMany: (...args: unknown[]) => leadUpdateMany(...args),
      findUnique: (...args: unknown[]) => leadFindUnique(...args),
    },
  },
  isPrismaUniqueViolation: (error: unknown) =>
    Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002'),
}));

import {
  advanceReplyMarker,
  isJobSuperseded,
  isReplyAlreadySent,
  loadHistory,
} from '../src/queues/workers';

function makeMessages(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `msg_${index + 1}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    text: `m${index + 1}`,
    createdAt: new Date(2026, 0, 1, 0, index),
  }));
}

beforeEach(() => {
  findMany.mockReset();
  findFirst.mockReset();
  leadUpdateMany.mockReset();
  leadFindUnique.mockReset();
});

describe('loadHistory', () => {
  it('returns the LAST 20 of 30 messages in chronological order', async () => {
    const all = makeMessages(30);
    // Emulate the DB honoring orderBy/take from the query args.
    findMany.mockImplementation(async (args: any) => {
      const sorted = [...all].sort((a, b) =>
        args.orderBy.createdAt === 'desc'
          ? b.createdAt.getTime() - a.createdAt.getTime()
          : a.createdAt.getTime() - b.createdAt.getTime(),
      );
      return sorted.slice(0, args.take);
    });

    const history = await loadHistory('lead_1');

    expect(history).toHaveLength(20);
    // Messages 11..30 — NOT 1..20.
    expect(history[0].text).toBe('m11');
    expect(history[19].text).toBe('m30');
    // Chronological order preserved for the prompt.
    expect(history.map((m) => m.text)).toEqual(
      Array.from({ length: 20 }, (_, i) => `m${i + 11}`),
    );
  });

  it('queries with desc ordering and take 20', async () => {
    findMany.mockResolvedValue([]);
    await loadHistory('lead_1');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'desc' }, take: 20 }),
    );
  });
});

describe('isJobSuperseded (queue-based, recency by generatedAt, incl. active)', () => {
  const T2 = new Date(2026, 0, 1, 0, 2).toISOString();
  const T5 = new Date(2026, 0, 1, 0, 5).toISOString();
  const older = {
    kind: 'generate' as const,
    leadId: 'lead_1',
    chatId: '1',
    businessConnectionId: 'biz',
    delayBucket: 'normal' as const,
    generatedAt: T2,
  };
  const newer = { ...older, generatedAt: T5 };

  function queueWith(jobs: Array<{ id: string; data: any }>) {
    return { getJobs: async () => jobs } as any;
  }

  it('is false when only this job is present', async () => {
    const queue = queueWith([{ id: 'self', data: older }]);
    await expect(isJobSuperseded(older, 'self', { queue })).resolves.toBe(false);
  });

  it('the OLDER of two concurrent-ACTIVE jobs defers, the NEWER proceeds', async () => {
    const queue = queueWith([
      { id: 'jOld', data: older },
      { id: 'jNew', data: newer },
    ]);
    // Only the older job sees a newer sibling → exactly one of the pair skips.
    await expect(isJobSuperseded(older, 'jOld', { queue })).resolves.toBe(true);
    await expect(isJobSuperseded(newer, 'jNew', { queue })).resolves.toBe(false);
  });

  it('ignores jobs for other chats/connections', async () => {
    const queue = queueWith([
      { id: 'x', data: { chatId: '2', businessConnectionId: 'biz', generatedAt: T5 } },
      { id: 'y', data: { chatId: '1', businessConnectionId: 'other', generatedAt: T5 } },
    ]);
    await expect(isJobSuperseded(older, 'self', { queue })).resolves.toBe(false);
  });

  it('does NOT count a message that scheduled no reply (no newer job exists)', async () => {
    const queue = queueWith([{ id: 'self', data: older }]);
    await expect(isJobSuperseded(older, 'self', { queue })).resolves.toBe(false);
  });

  it('breaks equal-generatedAt ties deterministically by job id', async () => {
    const queue = queueWith([
      { id: 'aaa', data: older },
      { id: 'zzz', data: older },
    ]);
    await expect(isJobSuperseded(older, 'aaa', { queue })).resolves.toBe(true);
    await expect(isJobSuperseded(older, 'zzz', { queue })).resolves.toBe(false);
  });
});

describe('isReplyAlreadySent (read-only pre-send check)', () => {
  const T5 = new Date(2026, 0, 1, 0, 5).toISOString();

  it('false when the marker is null — a lone reply always sends', async () => {
    leadFindUnique.mockResolvedValue({ lastOutboundGeneratedAt: null });
    await expect(isReplyAlreadySent('lead_1', T5)).resolves.toBe(false);
  });

  it('false when the marker is OLDER (this reply is newer) — must send', async () => {
    leadFindUnique.mockResolvedValue({ lastOutboundGeneratedAt: new Date(2026, 0, 1, 0, 2) });
    await expect(isReplyAlreadySent('lead_1', T5)).resolves.toBe(false);
  });

  it('true when a NEWER reply already committed (marker > this) — skip', async () => {
    leadFindUnique.mockResolvedValue({ lastOutboundGeneratedAt: new Date(2026, 0, 1, 0, 9) });
    await expect(isReplyAlreadySent('lead_1', T5)).resolves.toBe(true);
  });

  it('true when marker EQUALS this (retry after a successful send) — no duplicate', async () => {
    leadFindUnique.mockResolvedValue({ lastOutboundGeneratedAt: new Date(T5) });
    await expect(isReplyAlreadySent('lead_1', T5)).resolves.toBe(true);
  });

  it('REGRESSION GUARD: a lone reply whose send FAILED (marker not advanced) resends on retry', async () => {
    // Marker was never advanced because the send threw before advanceReplyMarker;
    // the retry must NOT be treated as already-sent.
    leadFindUnique.mockResolvedValue({ lastOutboundGeneratedAt: null });
    await expect(isReplyAlreadySent('lead_1', T5)).resolves.toBe(false);
  });
});

describe('advanceReplyMarker (monotonic, post-send)', () => {
  const T5 = new Date(2026, 0, 1, 0, 5).toISOString();

  it('advances only when strictly newer (never lowers)', async () => {
    leadUpdateMany.mockResolvedValue({ count: 1 });
    await advanceReplyMarker('lead_1', T5);
    const call = leadUpdateMany.mock.calls[0][0];
    expect(call.where.id).toBe('lead_1');
    expect(call.where.OR).toEqual([
      { lastOutboundGeneratedAt: null },
      { lastOutboundGeneratedAt: { lt: new Date(T5) } },
    ]);
    expect(call.data).toEqual({ lastOutboundGeneratedAt: new Date(T5) });
  });
});
