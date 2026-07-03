import { describe, expect, it, vi } from 'vitest';
import { processBusinessMessageUpdate } from '../src/telegram/telegramBusinessAdapter';

function makeFakePrisma() {
  const leads: any[] = [];
  const messages: any[] = [];

  return {
    leads,
    messages,
    lead: {
      findFirst: vi.fn(async ({ where }) =>
        leads.find(
          (lead) =>
            lead.telegramChatId === where.telegramChatId &&
            lead.businessConnectionId === where.businessConnectionId,
        ) ?? null,
      ),
      create: vi.fn(async ({ data }) => {
        const lead = { id: `lead_${leads.length + 1}`, ...data };
        leads.push(lead);
        return lead;
      }),
      update: vi.fn(async ({ where, data }) => {
        const lead = leads.find((item) => item.id === where.id);
        Object.assign(lead, data);
        return lead;
      }),
    },
    conversationMessage: {
      findFirst: vi.fn(async ({ where }) =>
        messages.find(
          (message) =>
            message.businessConnectionId === where.businessConnectionId &&
            message.chatId === where.chatId &&
            message.telegramMessageId === where.telegramMessageId &&
            message.role === where.role,
        ) ?? null,
      ),
      create: vi.fn(async ({ data }) => {
        // Emulates the DB unique constraint on inboundDedupKey (P2002).
        if (
          data.inboundDedupKey &&
          messages.some((message) => message.inboundDedupKey === data.inboundDedupKey)
        ) {
          const error = new Error('Unique constraint failed on inboundDedupKey') as Error & {
            code: string;
          };
          error.code = 'P2002';
          throw error;
        }
        const message = { id: `msg_${messages.length + 1}`, ...data };
        messages.push(message);
        return message;
      }),
    },
  };
}

describe('telegram business adapter', () => {
  it('creates lead and conversation message for real account business_message', async () => {
    const prisma = makeFakePrisma();
    const inboundHandler = vi.fn(async () => undefined);

    const result = await processBusinessMessageUpdate(
      {
        business_message: {
          message_id: 7,
          chat: { id: 123, type: 'private' },
          from: { id: 123, first_name: 'Ivan', username: 'ivan' },
          text: 'Нужен сайт для бизнеса',
          business_connection_id: 'biz_123',
        },
      },
      { prisma, inboundHandler },
    );

    expect(result.processed).toBe(true);
    expect(prisma.leads).toHaveLength(1);
    expect(prisma.messages).toHaveLength(1);
    expect(inboundHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        businessConnectionId: 'biz_123',
        leadId: 'lead_1',
        conversationMessageId: 'msg_1',
      }),
    );
  });

  it('deduplicates a redelivered business_message (no second outbound)', async () => {
    const prisma = makeFakePrisma();
    const inboundHandler = vi.fn(async () => undefined);
    const update = {
      business_message: {
        message_id: 7,
        chat: { id: 123, type: 'private' },
        from: { id: 123, first_name: 'Ivan', username: 'ivan' },
        text: 'Нужен сайт для бизнеса',
        business_connection_id: 'biz_123',
      },
    };

    const first = await processBusinessMessageUpdate(update, { prisma, inboundHandler });
    const second = await processBusinessMessageUpdate(update, { prisma, inboundHandler });

    expect(first.processed).toBe(true);
    expect(second).toEqual({ processed: false, reason: 'duplicate_update' });
    expect(prisma.messages).toHaveLength(1);
    expect(inboundHandler).toHaveBeenCalledTimes(1);
  });

  it('PARALLEL delivery of the same update creates exactly one message (DB unique key)', async () => {
    const prisma = makeFakePrisma();
    // Simulate the race: the fast-path findFirst check sees nothing for both
    // requests — only the DB unique constraint can stop the duplicate.
    prisma.conversationMessage.findFirst = vi.fn(async () => null);
    const inboundHandler = vi.fn(async () => undefined);
    const update = {
      business_message: {
        message_id: 7,
        chat: { id: 123, type: 'private' },
        from: { id: 123, first_name: 'Ivan', username: 'ivan' },
        text: 'Нужен сайт для бизнеса',
        business_connection_id: 'biz_123',
      },
    };

    const [first, second] = await Promise.all([
      processBusinessMessageUpdate(update, { prisma, inboundHandler }),
      processBusinessMessageUpdate(update, { prisma, inboundHandler }),
    ]);

    const processed = [first, second].filter((result) => result.processed);
    expect(processed).toHaveLength(1);
    expect([first, second].find((result) => !result.processed)).toEqual({
      processed: false,
      reason: 'duplicate_update',
    });
    expect(prisma.messages).toHaveLength(1);
    // The losing request must not schedule a second outbound job.
    expect(inboundHandler).toHaveBeenCalledTimes(1);
  });

  it('stores the inboundDedupKey on the inbound message', async () => {
    const prisma = makeFakePrisma();
    await processBusinessMessageUpdate(
      {
        business_message: {
          message_id: 42,
          chat: { id: 555, type: 'private' },
          from: { id: 555, first_name: 'Оля' },
          text: 'Здравствуйте',
          business_connection_id: 'biz_9',
        },
      },
      { prisma, inboundHandler: vi.fn(async () => undefined) },
    );
    expect(prisma.messages[0].inboundDedupKey).toBe('biz_9:555:42');
  });

  it('recovers when a racing request created the lead first (P2002 on lead)', async () => {
    const prisma = makeFakePrisma();
    const inboundHandler = vi.fn(async () => undefined);
    // First lookup misses (race), lead.create throws unique violation, re-find succeeds.
    const racedLead = {
      id: 'lead_raced',
      telegramChatId: '123',
      businessConnectionId: 'biz_123',
    };
    prisma.lead.findFirst = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(racedLead);
    prisma.lead.create = vi.fn(async () => {
      const error = new Error('Unique constraint failed') as Error & { code: string };
      error.code = 'P2002';
      throw error;
    });

    const result = await processBusinessMessageUpdate(
      {
        business_message: {
          message_id: 8,
          chat: { id: 123, type: 'private' },
          from: { id: 123, first_name: 'Ivan' },
          text: 'Привет',
          business_connection_id: 'biz_123',
        },
      },
      { prisma, inboundHandler },
    );

    expect(result.processed).toBe(true);
    expect(prisma.messages[0].leadId).toBe('lead_raced');
  });

  it('does not process a business_message without business_connection_id', async () => {
    const prisma = makeFakePrisma();
    const inboundHandler = vi.fn(async () => undefined);

    const result = await processBusinessMessageUpdate(
      {
        business_message: {
          message_id: 8,
          chat: { id: 123, type: 'private' },
          from: { id: 123, first_name: 'Ivan' },
          text: 'Нужен сайт',
        },
      },
      { prisma, inboundHandler },
    );

    expect(result).toEqual({ processed: false, reason: 'missing_business_connection_id' });
    expect(prisma.leads).toHaveLength(0);
    expect(inboundHandler).not.toHaveBeenCalled();
  });

  it('ignores regular message for account replies', async () => {
    const prisma = makeFakePrisma();
    const inboundHandler = vi.fn(async () => undefined);

    const result = await processBusinessMessageUpdate(
      {
        message: {
          message_id: 1,
          chat: { id: 123, type: 'private' },
          text: 'обычное сообщение',
        },
      },
      { prisma, inboundHandler },
    );

    expect(result).toEqual({ processed: false, reason: 'not_business_message' });
    expect(prisma.leads).toHaveLength(0);
    expect(inboundHandler).not.toHaveBeenCalled();
  });

  it('admin /send uses saved businessConnectionId and chatId', async () => {
    vi.resetModules();
    vi.stubEnv('ADMIN_CHAT_ID', '999');
    const { handleAdminCommand } = await import('../src/telegram/adminCommands');
    const sent: any[] = [];
    const prisma = {
      lead: {
        findUnique: vi.fn(async () => ({
          id: 'lead_1',
          telegramChatId: '123',
          businessConnectionId: 'biz_123',
        })),
      },
      conversationMessage: { create: vi.fn(async () => ({})) },
    };

    const handled = await handleAdminCommand(
      {
        message_id: 1,
        chat: { id: 999, type: 'private' },
        text: '/send lead_1 привет',
      },
      {
        prisma,
        telegramClient: {
          sendMessage: vi.fn(async (input) => {
            sent.push(input);
            return {};
          }),
        },
      },
    );

    expect(handled).toBe(true);
    expect(sent[0]).toMatchObject({
      chatId: '123',
      businessConnectionId: 'biz_123',
      text: 'привет',
    });
  });
});
