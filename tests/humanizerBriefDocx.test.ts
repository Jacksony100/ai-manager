import { describe, expect, it, vi } from 'vitest';
import { receiveBriefDocument } from '../src/agent/brief/briefService';
import { makeDocx, FILLED_BRIEF_PARAGRAPHS } from './helpers/makeDocx';

/**
 * Brief/DOCX two-step humanized flow (spec §19, §29.6): a quick ack goes out
 * inline; the разбор is SCHEDULED as a delayed brief_analysis job (when the
 * scheduler is wired) instead of being dumped inline.
 */
function fakePrisma() {
  const briefRequests: any[] = [];
  let seq = 0;
  return {
    briefRequests,
    briefRequest: {
      findFirst: vi.fn(async () => briefRequests[briefRequests.length - 1] ?? null),
      findUnique: vi.fn(async ({ where }: any) => briefRequests.find((r) => r.id === where.id) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `br_${++seq}`, ...data };
        briefRequests.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const row = briefRequests.find((r) => r.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    conversationMessage: { create: vi.fn(async ({ data }: any) => ({ id: `m_${++seq}`, ...data })) },
    lead: { update: vi.fn(async ({ data }: any) => data) },
    botEvent: { create: vi.fn(async ({ data }: any) => data) },
  };
}

function fakeTelegram() {
  const sentMessages: any[] = [];
  return {
    sentMessages,
    sendMessage: vi.fn(async (i: any) => {
      sentMessages.push(i);
      return {};
    }),
    sendDocument: vi.fn(async () => ({})),
  };
}

describe('receiveBriefDocument two-step flow', () => {
  it('sends the ack inline and SCHEDULES the analysis (does not dump it inline)', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();
    const scheduleAnalysis = vi.fn(async () => undefined);

    const result = await receiveBriefDocument(
      {
        conversationId: 'conv_1',
        chatId: '55',
        businessConnectionId: 'biz_1',
        leadId: 'lead_1',
        buffer: makeDocx(FILLED_BRIEF_PARAGRAPHS),
        fileName: 'БРИФ.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
      { prisma, telegram, scheduleAnalysis },
    );

    expect(result.status).toBe('parsed');
    // The разбор was scheduled, not sent inline.
    expect(scheduleAnalysis).toHaveBeenCalledTimes(1);
    const analysisText = scheduleAnalysis.mock.calls[0][0] as string;
    expect(analysisText.length).toBeGreaterThan(20);
    // Only the quick ack went out inline.
    expect(telegram.sentMessages).toHaveLength(1);
    expect(telegram.sentMessages[0].text).not.toBe(analysisText);
  });

  it('falls back to an inline разбор when scheduling the analysis fails (never silent)', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();
    const scheduleAnalysis = vi.fn(async () => {
      throw new Error('redis down');
    });

    const result = await receiveBriefDocument(
      {
        conversationId: 'conv_3',
        chatId: '77',
        businessConnectionId: 'biz_3',
        leadId: 'lead_3',
        buffer: makeDocx(FILLED_BRIEF_PARAGRAPHS),
        fileName: 'БРИФ.docx',
      },
      { prisma, telegram, scheduleAnalysis },
    );

    expect(result.status).toBe('parsed');
    expect(scheduleAnalysis).toHaveBeenCalledTimes(1);
    // Scheduling threw → the разбор was sent inline instead of being dropped.
    expect(telegram.sentMessages.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back to inline analysis when no scheduler is wired (ack + разбор)', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();

    const result = await receiveBriefDocument(
      {
        conversationId: 'conv_2',
        chatId: '9',
        businessConnectionId: 'biz_2',
        leadId: 'lead_2',
        buffer: makeDocx(FILLED_BRIEF_PARAGRAPHS),
        fileName: 'x.docx',
      },
      { prisma, telegram },
    );

    expect(result.status).toBe('parsed');
    // Ack + разбор both sent inline (never silent) — backward compatible.
    expect(telegram.sentMessages.length).toBeGreaterThanOrEqual(2);
  });
});
