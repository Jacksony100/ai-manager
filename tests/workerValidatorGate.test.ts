import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P0.6 acceptance: with STYLE_MEMORY_ENABLED=false a risky generated reply
 * still creates a HumanApproval draft and is NOT sent to the client; a safe
 * reply passes through sanitized. The gate is REPLY_VALIDATOR_ENABLED.
 */

const state = {
  generated: 'ok',
  approvals: [] as any[],
  drafts: [] as any[],
};

vi.mock('../src/db/prisma', () => ({
  prisma: {
    lead: {
      findUnique: vi.fn(async () => ({ id: 'lead_1', username: 'ivan', status: 'qualifying' })),
      update: vi.fn(async () => ({})),
    },
    conversationMessage: {
      findMany: vi.fn(async () => [
        { role: 'user', text: 'Сколько стоит лендинг?', createdAt: new Date() },
      ]),
      findFirst: vi.fn(async () => null),
    },
    brief: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async () => ({})),
    },
    offer: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({})),
    },
    humanApproval: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => {
        state.approvals.push(data);
        return { id: 'appr_1', ...data };
      }),
    },
  },
  isPrismaUniqueViolation: () => false,
}));

vi.mock('../src/agent/responseGenerator', () => ({
  generateBusinessResponse: vi.fn(async () => state.generated),
}));

vi.mock('../src/admin/adminNotifier', () => ({
  notifyAdmin: vi.fn(async () => true),
  notifyAssistantDraft: vi.fn(async (draft: any) => {
    state.drafts.push(draft);
    return true;
  }),
  notifyHumanNeeded: vi.fn(async () => true),
  notifyPaymentLinkSent: vi.fn(async () => true),
}));

vi.mock('../src/agent/leadMemoryService', () => ({
  maybeRefreshLeadMemory: vi.fn(async () => null),
}));

function makeJob(): any {
  return {
    id: 'job_1',
    data: {
      kind: 'generate',
      leadId: 'lead_1',
      chatId: '123',
      businessConnectionId: 'biz_1',
      delayBucket: 'normal',
      generatedAt: new Date().toISOString(),
      classification: {
        intent: 'business_lead',
        confidence: 0.9,
        allowedTopic: true,
        shouldReply: true,
        requiresApproval: false,
        reason: 'test',
        suggestedDelayBucket: 'normal',
      },
    },
  };
}

beforeEach(() => {
  state.approvals.length = 0;
  state.drafts.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('reply validator gate in the outbound worker', () => {
  it('risky reply → HumanApproval draft, nothing returned for sending (style memory OFF)', async () => {
    vi.resetModules();
    vi.stubEnv('STYLE_MEMORY_ENABLED', 'false');
    // REPLY_VALIDATOR_ENABLED intentionally NOT set → must default to true.
    const { resolveJobText } = await import('../src/queues/workers');

    state.generated = 'Гарантирую результат, дам скидку 50% и подпишем договор.';
    const text = await resolveJobText(makeJob());

    expect(text).toBeNull(); // not sent to the client
    expect(state.approvals).toHaveLength(1);
    expect(state.approvals[0].type).toBe('risky_reply');
    expect(state.drafts).toHaveLength(1);
  });

  it('safe reply passes through', async () => {
    vi.resetModules();
    vi.stubEnv('STYLE_MEMORY_ENABLED', 'false');
    const { resolveJobText } = await import('../src/queues/workers');

    state.generated = 'Подскажите, какая у вас ниша и какой результат хотите получить?';
    const text = await resolveJobText(makeJob());

    expect(text).toBe(state.generated);
    expect(state.approvals).toHaveLength(0);
  });

  it('REPLY_VALIDATOR_ENABLED=false bypasses the gate (explicit opt-out only)', async () => {
    vi.resetModules();
    vi.stubEnv('REPLY_VALIDATOR_ENABLED', 'false');
    const { resolveJobText } = await import('../src/queues/workers');

    state.generated = 'Гарантирую результат, дам скидку 50%.';
    const text = await resolveJobText(makeJob());

    expect(text).toBe(state.generated);
    expect(state.approvals).toHaveLength(0);
  });
});
