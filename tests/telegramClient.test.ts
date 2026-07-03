import { describe, expect, it, vi } from 'vitest';
import {
  isRetriableTelegramStatus,
  telegramBackoffMs,
  TelegramClient,
  TelegramClientError,
  type TelegramFetchLike,
} from '../src/telegram/telegramClient';

const okSend = {
  ok: true,
  status: 200,
  json: async () => ({ ok: true, result: { message_id: 1 } }),
};

function telegramError(status: number, description: string, retryAfter?: number) {
  return {
    ok: false,
    status,
    json: async () => ({
      ok: false,
      error_code: status,
      description,
      ...(retryAfter !== undefined ? { parameters: { retry_after: retryAfter } } : {}),
    }),
  };
}

function makeClient(fetchImpl: TelegramFetchLike, overrides: Record<string, unknown> = {}) {
  return new TelegramClient('test-token', {
    fetchImpl,
    baseDelayMs: 1,
    minSendIntervalMs: 0,
    ...overrides,
  });
}

describe('telegram client retry helpers (pure)', () => {
  it('flags 429 and 5xx as retriable, 4xx as not', () => {
    expect(isRetriableTelegramStatus(429)).toBe(true);
    expect(isRetriableTelegramStatus(500)).toBe(true);
    expect(isRetriableTelegramStatus(400)).toBe(false);
    expect(isRetriableTelegramStatus(403)).toBe(false);
    expect(isRetriableTelegramStatus(undefined)).toBe(true); // network error
  });

  it('honors retry_after (seconds → ms, capped at 30s), else exponential backoff', () => {
    expect(telegramBackoffMs(0, 2)).toBe(2000);
    expect(telegramBackoffMs(0, 120)).toBe(30_000);
    expect(telegramBackoffMs(0, undefined, 400)).toBe(400);
    expect(telegramBackoffMs(1, undefined, 400)).toBe(800);
    expect(telegramBackoffMs(10, undefined, 400)).toBe(8000);
  });
});

describe('telegram client call behavior', () => {
  it('retries a 429 with retry_after then succeeds', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      return calls === 1 ? telegramError(429, 'Too Many Requests', 0.001) : okSend;
    });
    await expect(client.sendMessage({ chatId: 1, text: 'x' })).resolves.toBeTruthy();
    expect(calls).toBe(2);
  });

  it('retries a 500 then succeeds', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      return calls === 1 ? telegramError(500, 'Internal Server Error') : okSend;
    });
    await expect(client.sendMessage({ chatId: 1, text: 'x' })).resolves.toBeTruthy();
    expect(calls).toBe(2);
  });

  it('does NOT retry a 400 and surfaces a structured error', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      return telegramError(400, 'Bad Request: chat not found');
    });
    const error = await client
      .sendMessage({ chatId: 1, text: 'секретный текст клиента' })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(TelegramClientError);
    expect((error as TelegramClientError).status).toBe(400);
    expect((error as TelegramClientError).method).toBe('sendMessage');
    // Privacy: the error must not carry the message text.
    expect((error as TelegramClientError).message).not.toContain('секретный');
    expect(calls).toBe(1);
  });

  it('retries a network error then succeeds', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      if (calls === 1) throw new Error('ECONNRESET');
      return okSend;
    });
    await expect(client.sendMessage({ chatId: 1, text: 'x' })).resolves.toBeTruthy();
    expect(calls).toBe(2);
  });

  it('gives up after maxRetries network errors', async () => {
    let calls = 0;
    const client = makeClient(
      async () => {
        calls += 1;
        throw new Error('ECONNRESET');
      },
      { maxRetries: 1 },
    );
    await expect(client.sendMessage({ chatId: 1, text: 'x' })).rejects.toBeInstanceOf(
      TelegramClientError,
    );
    expect(calls).toBe(2); // initial + 1 retry
  });

  it('throws immediately when the token is missing', async () => {
    const fetchImpl = vi.fn(async () => okSend);
    const client = new TelegramClient('', { fetchImpl });
    await expect(client.getMe()).rejects.toThrow('TELEGRAM_BOT_TOKEN');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('spaces out sends to the same chat (per-chat limiter)', async () => {
    const timestamps: number[] = [];
    const client = makeClient(
      async () => {
        timestamps.push(Date.now());
        return okSend;
      },
      { minSendIntervalMs: 40 },
    );
    await Promise.all([
      client.sendMessage({ chatId: 1, text: 'a', businessConnectionId: 'biz' }),
      client.sendMessage({ chatId: 1, text: 'b', businessConnectionId: 'biz' }),
    ]);
    expect(timestamps).toHaveLength(2);
    const gap = Math.abs(timestamps[1] - timestamps[0]);
    expect(gap).toBeGreaterThanOrEqual(30); // ~minSendIntervalMs, with timer slack
  });
});
