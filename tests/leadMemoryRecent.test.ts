import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * P0.1 acceptance for rolling memory: the summary is built from the LAST 60
 * messages (desc + reverse), not the first 60 of a long conversation.
 */

const findManyArgs: any[] = [];

vi.mock('../src/db/prisma', () => ({
  prisma: {
    lead: {
      findUnique: vi.fn(async () => ({
        status: 'qualifying',
        firstName: 'Иван',
        lastName: null,
        username: 'ivan',
        memorySummary: null,
        memoryMsgCount: 0,
      })),
      update: vi.fn(async () => ({})),
    },
    conversationMessage: {
      count: vi.fn(async () => 100),
      findMany: vi.fn(async (args: any) => {
        findManyArgs.push(args);
        return [];
      }),
    },
    brief: { findUnique: vi.fn(async () => null) },
  },
  isPrismaUniqueViolation: () => false,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('maybeRefreshLeadMemory', () => {
  it('reads the last 60 messages (orderBy desc, take 60) on a 100-message lead', async () => {
    vi.resetModules();
    vi.stubEnv('LEAD_MEMORY_ENABLED', 'true');
    const { maybeRefreshLeadMemory } = await import('../src/agent/leadMemoryService');

    await maybeRefreshLeadMemory('lead_1');

    expect(findManyArgs.length).toBeGreaterThan(0);
    expect(findManyArgs[0]).toMatchObject({ orderBy: { createdAt: 'desc' }, take: 60 });
  });
});
