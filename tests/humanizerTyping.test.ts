import { describe, expect, it, vi } from 'vitest';
import { waitWithTyping } from '../src/agent/humanizer';

/**
 * Typing loop (spec §14, §29.3). elapsed is accumulated from the injected sleep,
 * so a noop sleep makes the pulse count deterministic without real timers.
 */
const noopSleep = async () => undefined;

describe('waitWithTyping', () => {
  it('pulses sendChatAction across the window (8.5s / 3s pulse → 3 calls)', async () => {
    const client = { sendChatAction: vi.fn(async () => undefined) };
    const result = await waitWithTyping({
      client,
      chatId: '1',
      businessConnectionId: 'b',
      durationMs: 8_500,
      pulseMs: 3_000,
      enabled: true,
      sleepImpl: noopSleep,
    });
    expect(result).toBe('done');
    expect(client.sendChatAction).toHaveBeenCalledTimes(3);
  });

  it('aborts immediately when shouldAbort is true (no typing)', async () => {
    const client = { sendChatAction: vi.fn(async () => undefined) };
    const result = await waitWithTyping({
      client,
      chatId: '1',
      businessConnectionId: 'b',
      durationMs: 5_000,
      pulseMs: 3_000,
      enabled: true,
      shouldAbort: async () => true,
      sleepImpl: noopSleep,
    });
    expect(result).toBe('aborted');
    expect(client.sendChatAction).not.toHaveBeenCalled();
  });

  it('waits without typing when disabled', async () => {
    const client = { sendChatAction: vi.fn(async () => undefined) };
    const result = await waitWithTyping({
      client,
      chatId: '1',
      businessConnectionId: 'b',
      durationMs: 4_000,
      pulseMs: 3_000,
      enabled: false,
      sleepImpl: noopSleep,
    });
    expect(result).toBe('done');
    expect(client.sendChatAction).not.toHaveBeenCalled();
  });

  it('zero duration returns done after one abort check', async () => {
    const client = { sendChatAction: vi.fn(async () => undefined) };
    const result = await waitWithTyping({
      client,
      chatId: '1',
      businessConnectionId: 'b',
      durationMs: 0,
      pulseMs: 3_000,
      enabled: true,
    });
    expect(result).toBe('done');
    expect(client.sendChatAction).not.toHaveBeenCalled();
  });
});
