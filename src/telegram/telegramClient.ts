import { env } from '../config/env';
import type { TelegramUpdate } from './telegram.types';

const TELEGRAM_API_BASE = 'https://api.telegram.org';

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export class TelegramClientError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly description?: string,
    readonly retryAfter?: number,
    readonly method?: string,
  ) {
    super(message);
    this.name = 'TelegramClientError';
  }
}

/** Injectable fetch shape (same contract as agent/llm.ts) for offline tests. */
export type TelegramFetchLike = (
  url: string,
  init: any,
) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

/** 429 and 5xx are transient; 4xx (bad request/forbidden/kicked) are not. Pure. */
export function isRetriableTelegramStatus(status?: number): boolean {
  if (status === undefined) return true; // network error / timeout
  return status === 429 || (status >= 500 && status <= 599);
}

/**
 * Delay before the next attempt: Telegram's own `retry_after` wins (capped at
 * 30s), otherwise exponential backoff capped at 8s. Pure.
 */
export function telegramBackoffMs(
  attempt: number,
  retryAfterSeconds?: number,
  baseDelayMs = 400,
): number {
  if (retryAfterSeconds && retryAfterSeconds > 0) return Math.min(retryAfterSeconds * 1000, 30_000);
  return Math.min(baseDelayMs * 2 ** attempt, 8000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface SendMessageInput {
  chatId: number | string;
  text: string;
  businessConnectionId?: string;
  replyToMessageId?: number;
  disableNotification?: boolean;
}

export interface ReadBusinessMessageInput {
  businessConnectionId: string;
  chatId: number;
  messageId: number;
}

export interface TelegramClientOptions {
  fetchImpl?: TelegramFetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  minSendIntervalMs?: number;
}

export class TelegramClient {
  /** Last send timestamp per `${businessConnectionId}:${chatId}` for light spacing. */
  private readonly lastSendAt = new Map<string, number>();

  constructor(
    private readonly token = env.TELEGRAM_BOT_TOKEN,
    private readonly options: TelegramClientOptions = {},
  ) {}

  private async call<T>(
    method: string,
    body: Record<string, unknown>,
    callTimeoutMs?: number,
  ): Promise<T> {
    if (!this.token) {
      throw new TelegramClientError('TELEGRAM_BOT_TOKEN is not set');
    }

    const doFetch = (this.options.fetchImpl ??
      (globalThis.fetch as unknown as TelegramFetchLike)) as TelegramFetchLike;
    const timeoutMs = callTimeoutMs ?? this.options.timeoutMs ?? env.TELEGRAM_TIMEOUT_MS;
    const maxRetries = this.options.maxRetries ?? env.TELEGRAM_MAX_RETRIES;
    const url = `${TELEGRAM_API_BASE}/bot${this.token}/${method}`;
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };

    let lastError: TelegramClientError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Awaited<ReturnType<TelegramFetchLike>>;
      let data: TelegramApiResponse<T>;
      try {
        response = await doFetch(url, { ...init, signal: controller.signal });
        // Read the body INSIDE the try so the timeout also covers a stalled
        // response stream (a long-poll body that never finishes would otherwise
        // hang past timeoutMs). clearTimeout runs in finally after this awaits.
        data = (await response.json().catch(() => ({}))) as TelegramApiResponse<T>;
      } catch (error) {
        // Network error, timeout abort, or stalled body. The structured error
        // never includes the message text — only method + cause (privacy-safe).
        lastError = new TelegramClientError(
          `Telegram ${method} network error: ${error instanceof Error ? error.name : 'unknown'}`,
          undefined,
          undefined,
          undefined,
          method,
        );
        if (attempt < maxRetries) {
          await sleep(telegramBackoffMs(attempt, undefined, this.options.baseDelayMs));
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timer);
      }

      if (response.ok && data.ok) return data.result as T;

      const status = data.error_code ?? response.status;
      const retryAfter = data.parameters?.retry_after;
      lastError = new TelegramClientError(
        `Telegram ${method} failed: ${data.description ?? response.status}`,
        status,
        data.description,
        retryAfter,
        method,
      );

      // 429 waits for Telegram's retry_after; 5xx uses backoff; 4xx fails fast.
      if (isRetriableTelegramStatus(status) && attempt < maxRetries) {
        await sleep(telegramBackoffMs(attempt, retryAfter, this.options.baseDelayMs));
        continue;
      }
      throw lastError;
    }
    throw lastError ?? new TelegramClientError(`Telegram ${method} failed`);
  }

  /**
   * Minimal per-conversation spacing so bounded retries and bursts cannot spam
   * a single chat. The slot is reserved synchronously, so concurrent sends to
   * the same chat queue up instead of firing together.
   */
  private async throttleSend(key: string): Promise<void> {
    const minInterval = this.options.minSendIntervalMs ?? env.TELEGRAM_MIN_SEND_INTERVAL_MS;
    if (minInterval <= 0) return;
    const now = Date.now();
    // Unbounded-growth guard: prune only PAST reservations, never a full clear()
    // (that would wipe live reservations and let queued sends to one chat fire
    // unspaced).
    if (this.lastSendAt.size > 5000) {
      for (const [entryKey, reservedUntil] of this.lastSendAt) {
        if (reservedUntil <= now) this.lastSendAt.delete(entryKey);
      }
    }
    const nextFree = Math.max(now, (this.lastSendAt.get(key) ?? 0) + minInterval);
    this.lastSendAt.set(key, nextFree);
    if (nextFree > now) await sleep(nextFree - now);
  }

  // NOTE: sendMessage retries are at-least-once. Telegram has no idempotency key
  // for sendMessage, so if a send is actually delivered but the response times
  // out / 5xx-es, a retry can produce a duplicate client message. This is a
  // deliberate trade-off (spec P0.7 requires retry on 429/5xx/network): for a
  // sales bot a rare duplicate is preferable to a silently dropped reply.
  async sendMessage(input: SendMessageInput): Promise<unknown> {
    await this.throttleSend(`${input.businessConnectionId ?? ''}:${input.chatId}`);
    return this.call('sendMessage', {
      chat_id: input.chatId,
      text: input.text,
      business_connection_id: input.businessConnectionId,
      reply_parameters: input.replyToMessageId
        ? { message_id: input.replyToMessageId }
        : undefined,
      disable_notification: input.disableNotification,
      link_preview_options: { is_disabled: true },
    });
  }

  /**
   * Upload a document (e.g. the brief DOCX) to a chat via multipart/form-data
   * (spec §1.1, §5.4). Kept separate from `call()` (which is JSON-only). The
   * caption is the accompanying text; keep it plain (the style guard runs before
   * this). Throttled like sendMessage so bursts don't spam one chat.
   */
  async sendDocument(input: {
    chatId: number | string;
    document: Buffer;
    fileName: string;
    businessConnectionId?: string;
    caption?: string;
    mime?: string;
    replyToMessageId?: number;
  }): Promise<unknown> {
    if (!this.token) throw new TelegramClientError('TELEGRAM_BOT_TOKEN is not set');
    await this.throttleSend(`${input.businessConnectionId ?? ''}:${input.chatId}`);

    const form = new FormData();
    form.append('chat_id', String(input.chatId));
    if (input.businessConnectionId) form.append('business_connection_id', input.businessConnectionId);
    if (input.caption) form.append('caption', input.caption);
    if (input.replyToMessageId) {
      form.append('reply_parameters', JSON.stringify({ message_id: input.replyToMessageId }));
    }
    const blob = new Blob([new Uint8Array(input.document)], {
      type: input.mime ?? 'application/octet-stream',
    });
    form.append('document', blob, input.fileName);

    const url = `${TELEGRAM_API_BASE}/bot${this.token}/sendDocument`;
    // Bounded by a timeout (uploads can otherwise hang). Single attempt: a
    // multipart document upload isn't safely replayable, and the caller treats
    // the send as best-effort.
    const timeoutMs = this.options.timeoutMs ?? env.TELEGRAM_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Awaited<ReturnType<typeof fetch>>;
    try {
      res = await (globalThis.fetch as typeof fetch)(url, { method: 'POST', body: form, signal: controller.signal });
    } catch (error) {
      throw new TelegramClientError(
        `Telegram sendDocument network error: ${error instanceof Error ? error.name : 'unknown'}`,
        undefined,
        undefined,
        undefined,
        'sendDocument',
      );
    } finally {
      clearTimeout(timer);
    }
    const data = (await res.json().catch(() => ({}))) as TelegramApiResponse<unknown>;
    if (!res.ok || !data.ok) {
      throw new TelegramClientError(
        `Telegram sendDocument failed: ${data.description ?? res.status}`,
        data.error_code ?? res.status,
        data.description,
        data.parameters?.retry_after,
        'sendDocument',
      );
    }
    return data.result;
  }

  async readBusinessMessage(input: ReadBusinessMessageInput): Promise<unknown> {
    return this.call('readBusinessMessage', {
      business_connection_id: input.businessConnectionId,
      chat_id: input.chatId,
      message_id: input.messageId,
    });
  }

  /** "печатает…" indicator (spec §9). Best-effort — callers ignore failures. */
  async sendChatAction(input: {
    chatId: number | string;
    businessConnectionId?: string;
    action?: string;
  }): Promise<unknown> {
    return this.call('sendChatAction', {
      chat_id: input.chatId,
      business_connection_id: input.businessConnectionId,
      action: input.action ?? 'typing',
    });
  }

  /** Resolve a Telegram file_id to a downloadable file_path (spec §6 receipts). */
  async getFile(fileId: string): Promise<{ file_id: string; file_path?: string; file_size?: number }> {
    return this.call('getFile', { file_id: fileId });
  }

  /** Download a resolved file (binary). Uses the file endpoint, not the Bot API. */
  async downloadFile(filePath: string): Promise<Buffer> {
    if (!this.token) throw new TelegramClientError('TELEGRAM_BOT_TOKEN is not set');
    const url = `${TELEGRAM_API_BASE}/file/bot${this.token}/${filePath}`;
    const res = await (globalThis.fetch as typeof fetch)(url);
    if (!res.ok) throw new TelegramClientError(`Telegram file download failed: ${res.status}`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }

  async setWebhook(url: string, secretToken?: string): Promise<unknown> {
    return this.call('setWebhook', {
      url,
      secret_token: secretToken,
      allowed_updates: [
        'message',
        'business_connection',
        'business_message',
        'edited_business_message',
        'deleted_business_messages',
      ],
    });
  }

  async deleteWebhook(dropPendingUpdates = false): Promise<unknown> {
    return this.call('deleteWebhook', { drop_pending_updates: dropPendingUpdates });
  }

  async getWebhookInfo(): Promise<{
    url?: string;
    has_custom_certificate?: boolean;
    pending_update_count?: number;
    last_error_date?: number;
    last_error_message?: string;
    max_connections?: number;
    allowed_updates?: string[];
  }> {
    return this.call('getWebhookInfo', {});
  }

  async getMe(): Promise<{ id: number; username?: string; can_connect_to_business?: boolean }> {
    return this.call('getMe', {});
  }

  /** Long-polling: fetch pending updates. Used when TELEGRAM_MODE=polling. */
  async getUpdates(input: {
    offset?: number;
    timeout?: number;
    allowedUpdates?: string[];
  }): Promise<TelegramUpdate[]> {
    const pollSeconds = input.timeout ?? 25;
    return this.call<TelegramUpdate[]>(
      'getUpdates',
      {
        offset: input.offset,
        timeout: pollSeconds,
        allowed_updates: input.allowedUpdates,
      },
      // Long poll holds the connection up to `pollSeconds` server-side — the
      // client abort must always be longer than that, not TELEGRAM_TIMEOUT_MS.
      pollSeconds * 1000 + 10_000,
    );
  }
}

export const telegramClient = new TelegramClient();
