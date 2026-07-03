import { describe, expect, it, vi } from 'vitest';
import {
  canAutoEstimateAfterBrief,
  getBriefRequestByConversation,
  receiveBriefDocument,
  sendBriefToConversation,
  shouldSendBrief,
} from '../src/agent/brief/briefService';
import { extractProjectBrief } from '../src/agent/brief/briefExtraction';
import { BriefSettingsSchema } from '../src/settings/settingsService';
import { makeDocx, FILLED_BRIEF_PARAGRAPHS, FILLED_BRIEF_TEXT } from './helpers/makeDocx';

function fakePrisma() {
  const briefRequests: any[] = [];
  const messages: any[] = [];
  const events: any[] = [];
  let seq = 0;
  return {
    briefRequests,
    messages,
    events,
    briefTemplate: {
      findFirst: vi.fn(async () => ({
        id: 'tpl_1',
        fileName: 'БРИФ.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filePath: null, // → readBriefTemplateBuffer falls back to the shipped asset
        isActive: true,
      })),
      findUnique: vi.fn(async () => null),
    },
    briefRequest: {
      findFirst: vi.fn(async ({ where }: any) => {
        let items = briefRequests.filter((r) => r.conversationId === where.conversationId);
        if (where.status?.in) items = items.filter((r) => where.status.in.includes(r.status));
        return items[items.length - 1] ?? null;
      }),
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
    conversationMessage: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `m_${++seq}`, ...data };
        messages.push(row);
        return row;
      }),
    },
    lead: { update: vi.fn(async ({ data }: any) => data) },
    botEvent: {
      create: vi.fn(async ({ data }: any) => {
        events.push(data);
        return data;
      }),
    },
  };
}

function fakeTelegram() {
  const sentMessages: any[] = [];
  const sentDocuments: any[] = [];
  return {
    sentMessages,
    sentDocuments,
    sendMessage: vi.fn(async (input: any) => {
      sentMessages.push(input);
      return {};
    }),
    sendDocument: vi.fn(async (input: any) => {
      sentDocuments.push(input);
      return {};
    }),
  };
}

describe('briefFlow (spec §10.3) — send', () => {
  it('sendBrief creates a BriefRequest and sends the document', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();
    const result = await sendBriefToConversation(
      { conversationId: 'conv_1', chatId: '123', businessConnectionId: 'biz_1', leadId: 'lead_1' },
      { prisma, telegram },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.status).toBe('sent');
    expect(prisma.briefRequests).toHaveLength(1);
    expect(prisma.briefRequests[0].status).toBe('sent');
    expect(telegram.sendDocument).toHaveBeenCalledTimes(1);
    expect(telegram.sentMessages).toHaveLength(1);
  });

  it('returns no_active_template when there is none', async () => {
    const prisma = fakePrisma();
    prisma.briefTemplate.findFirst = vi.fn(async () => null);
    const telegram = fakeTelegram();
    const result = await sendBriefToConversation(
      { conversationId: 'conv_x', chatId: '1', businessConnectionId: 'b', leadId: 'l' },
      { prisma, telegram },
    );
    expect(result).toMatchObject({ ok: false, reason: 'no_active_template' });
    expect(telegram.sendDocument).not.toHaveBeenCalled();
  });
});

describe('briefFlow — incoming DOCX transitions uploaded → parsed', () => {
  it('reuses the sent request, parses the file and replies', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();
    // First: a brief was sent.
    await sendBriefToConversation(
      { conversationId: 'conv_2', chatId: '55', businessConnectionId: 'biz_2', leadId: 'lead_2' },
      { prisma, telegram },
    );
    expect(prisma.briefRequests[0].status).toBe('sent');

    // Then: the client sends the filled DOCX back.
    const buffer = makeDocx(FILLED_BRIEF_PARAGRAPHS);
    const result = await receiveBriefDocument(
      {
        conversationId: 'conv_2',
        chatId: '55',
        businessConnectionId: 'biz_2',
        leadId: 'lead_2',
        buffer,
        fileName: 'БРИФ.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
      { prisma, telegram },
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe('parsed');
    expect(result.brief?.meta.projectType).toBe('Интернет-магазин');
    // Same request reused (not a duplicate).
    expect(prisma.briefRequests).toHaveLength(1);
    expect(prisma.briefRequests[0].status).toBe('parsed');
    expect(prisma.briefRequests[0].generatedDocMarkdown).toContain('Проект по брифу');
    // Ack + parsed reply were sent to the client (never silent).
    expect(telegram.sentMessages.length).toBeGreaterThanOrEqual(2);

    const found = await getBriefRequestByConversation('conv_2', { prisma });
    expect(found?.status).toBe('parsed');
  });

  it('marks a near-empty brief as empty and asks to fill key points', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();
    const buffer = makeDocx(['Просто пустой файл без ответов на вопросы брифа, ничего полезного тут нет совсем.']);
    const result = await receiveBriefDocument(
      { conversationId: 'conv_3', chatId: '9', businessConnectionId: 'biz_3', leadId: 'lead_3', buffer, fileName: 'x.docx' },
      { prisma, telegram },
    );
    expect(result.status).toBe('empty');
    expect(telegram.sentMessages.some((m) => /почти нет ответов/i.test(m.text))).toBe(true);
  });

  it('parse failure sets status parse_failed and still replies (never silent)', async () => {
    const prisma = fakePrisma();
    const telegram = fakeTelegram();
    const result = await receiveBriefDocument(
      { conversationId: 'conv_4', chatId: '7', businessConnectionId: 'biz_4', leadId: 'lead_4', buffer: Buffer.from('not a docx at all'), fileName: 'broken.docx' },
      { prisma, telegram },
    );
    expect(result.ok).toBe(false);
    expect(result.status).toBe('parse_failed');
    expect(prisma.briefRequests[0].status).toBe('parse_failed');
    // Client still got the ack + a "send DOCX" fallback message.
    expect(telegram.sentMessages.length).toBeGreaterThanOrEqual(1);
  });
});

describe('briefFlow — pure decision helpers (spec §1.2, §8)', () => {
  const settings = (over: Record<string, unknown> = {}) => BriefSettingsSchema.parse(over);

  it('shouldSendBrief respects mode + conditions', () => {
    expect(shouldSendBrief({ settings: settings({ autoSendMode: 'off' }), collectedFieldsCount: 5, estimateRequested: true })).toEqual({ send: false, suggest: false });
    expect(shouldSendBrief({ settings: settings({ autoSendMode: 'auto' }), collectedFieldsCount: 0, estimateRequested: true })).toEqual({ send: true, suggest: false });
    expect(shouldSendBrief({ settings: settings({ autoSendMode: 'suggest' }), collectedFieldsCount: 0, projectIsComplex: true })).toEqual({ send: false, suggest: true });
    expect(shouldSendBrief({ settings: settings({ autoSendMode: 'suggest' }), collectedFieldsCount: 0 })).toEqual({ send: false, suggest: false });
  });

  it('requireHumanReview blocks an auto estimate until reviewed', () => {
    const brief = extractProjectBrief(FILLED_BRIEF_TEXT).brief; // no missing critical fields
    expect(canAutoEstimateAfterBrief({ brief, requireHumanReview: true, reviewed: false })).toBe(false);
    expect(canAutoEstimateAfterBrief({ brief, requireHumanReview: true, reviewed: true })).toBe(true);
    expect(canAutoEstimateAfterBrief({ brief, requireHumanReview: false, reviewed: false })).toBe(true);
  });

  it('missing critical fields block an auto estimate even without review', () => {
    const thin = extractProjectBrief('3.1. Что нужно?\nсайт').brief;
    expect(thin.meta.missingCriticalFields.length).toBeGreaterThan(0);
    expect(canAutoEstimateAfterBrief({ brief: thin, requireHumanReview: false, reviewed: true })).toBe(false);
  });
});
