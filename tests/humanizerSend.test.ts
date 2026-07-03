import { describe, expect, it, vi } from 'vitest';
import { sendHumanizedReply } from '../src/queues/workers';
import { buildHumanizerConfig } from '../src/agent/humanizer';

/**
 * Worker humanized delivery (spec §16-§18). sendHumanizedReply is fully
 * injectable (telegram / sleep / abort / onFirstChunkSent / config) so we drive
 * it without Telegram, a DB or real timers.
 */
function fakeTelegram() {
  const order: string[] = [];
  return {
    order,
    sendChatAction: vi.fn(async () => {
      order.push('typing');
    }),
    sendMessage: vi.fn(async (i: any) => {
      order.push(`send:${i.text}`);
      return {};
    }),
    readBusinessMessage: vi.fn(async () => {
      order.push('read');
      return {};
    }),
  };
}

function makeJob() {
  return {
    id: 'job_1',
    data: {
      kind: 'generate' as const,
      purpose: 'reply' as const,
      scenario: 'normal_reply' as const,
      leadId: 'lead_1',
      chatId: '1',
      businessConnectionId: 'b',
      delayBucket: 'normal' as const,
      replyToMessageId: 42,
      generatedAt: new Date('2026-07-03T10:00:00Z').toISOString(),
    },
  };
}

const config = buildHumanizerConfig(null);
const TWO_PARAS = 'Да, понял, тут нужен нормальный лендинг под доставку.\n\nУточните город, меню и сроки запуска, и я соберу смету.';

describe('sendHumanizedReply', () => {
  it('reads, types, then streams chunks; first chunk reply-quoted', async () => {
    const telegram = fakeTelegram();
    const result = await sendHumanizedReply(
      { job: makeJob() as any, text: TWO_PARAS, aiSettings: null },
      { telegram, sleep: async () => undefined, config, shouldAbort: async () => false },
    );

    expect(result.aborted).toBe(false);
    expect(result.sentChunks).toHaveLength(2);
    // Read receipt + typing happen before the first send.
    expect(telegram.readBusinessMessage).toHaveBeenCalledTimes(1);
    const firstSend = telegram.order.findIndex((o) => o.startsWith('send:'));
    expect(telegram.order.indexOf('read')).toBeLessThan(firstSend);
    expect(telegram.order.indexOf('typing')).toBeLessThan(firstSend);
    // First chunk quotes the client message, the rest do not.
    expect(telegram.sendMessage.mock.calls[0][0].replyToMessageId).toBe(42);
    expect(telegram.sendMessage.mock.calls[1][0].replyToMessageId).toBeUndefined();
  });

  it('aborts before any send when the reply is stale (nothing delivered)', async () => {
    const telegram = fakeTelegram();
    const result = await sendHumanizedReply(
      { job: makeJob() as any, text: TWO_PARAS, aiSettings: null },
      { telegram, sleep: async () => undefined, config, shouldAbort: async () => true },
    );

    expect(result.aborted).toBe(true);
    expect(result.sentChunks).toHaveLength(0);
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('does not chunk a payment reply (single exact message)', async () => {
    const telegram = fakeTelegram();
    const job = makeJob();
    job.data.kind = 'payment' as any;
    job.data.purpose = 'payment' as any;
    job.data.scenario = 'payment' as any;
    const result = await sendHumanizedReply(
      { job: job as any, text: TWO_PARAS, aiSettings: null },
      { telegram, sleep: async () => undefined, config, shouldAbort: async () => false },
    );
    expect(result.sentChunks).toHaveLength(1);
    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('instant answerSpeedMode → single instant message (no chunk split)', async () => {
    const telegram = fakeTelegram();
    const result = await sendHumanizedReply(
      { job: makeJob() as any, text: TWO_PARAS, aiSettings: { answerSpeedMode: 'instant' } as any },
      { telegram, sleep: async () => undefined, config, shouldAbort: async () => false },
    );
    expect(result.sentChunks).toHaveLength(1);
    expect(telegram.readBusinessMessage).not.toHaveBeenCalled();
  });
});
