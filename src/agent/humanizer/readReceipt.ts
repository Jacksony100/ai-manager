import type { telegramClient } from '../../telegram/telegramClient';
import { sleep } from './timing';

/**
 * Read receipts (spec §13). The bot does not mark a message read instantly: it
 * waits a short human delay, then calls `readBusinessMessage` best-effort. Never
 * throws — a failed/skipped read receipt must not break the reply.
 */

export interface ReadReceiptClient {
  readBusinessMessage: (typeof telegramClient)['readBusinessMessage'];
}

export interface MaybeMarkReadInput {
  client: ReadReceiptClient;
  enabled: boolean;
  businessConnectionId: string;
  chatId: string | number;
  telegramMessageId?: number;
  delayMs: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

export async function maybeMarkRead(input: MaybeMarkReadInput): Promise<void> {
  if (!input.enabled) return;
  if (!input.telegramMessageId) return;
  if (!input.businessConnectionId) return;

  const chatIdNum = Number(input.chatId);
  if (!Number.isFinite(chatIdNum)) return; // cannot address readBusinessMessage — skip, don't throw

  const sleepImpl = input.sleepImpl ?? sleep;
  await sleepImpl(input.delayMs);
  await input.client
    .readBusinessMessage({
      businessConnectionId: input.businessConnectionId,
      chatId: chatIdNum,
      messageId: input.telegramMessageId,
    })
    .catch(() => undefined);
}
