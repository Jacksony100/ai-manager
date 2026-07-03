import { sleep } from './timing';

/**
 * Typing loop (spec §14). The old behavior fired one `sendChatAction`; Telegram's
 * typing indicator lasts ~5s, so a long pause needs re-sending on a pulse to stay
 * visibly "печатает…". Aborts promptly (checked each pulse) when the reply became
 * stale — the caller passes `shouldAbort`.
 */

export interface TypingClient {
  sendChatAction(input: {
    chatId: number | string;
    businessConnectionId?: string;
    action?: string;
  }): Promise<unknown>;
}

export interface WaitWithTypingInput {
  client: TypingClient;
  chatId: string | number;
  businessConnectionId: string;
  durationMs: number;
  pulseMs: number;
  enabled: boolean;
  shouldAbort?: () => Promise<boolean> | boolean;
  sleepImpl?: (ms: number) => Promise<void>;
}

export async function waitWithTyping(input: WaitWithTypingInput): Promise<'done' | 'aborted'> {
  const durationMs = Math.max(0, input.durationMs);
  const sleepImpl = input.sleepImpl ?? sleep;

  // Even a zero-duration window checks the abort flag once (a newer message that
  // arrived during generation must still cancel before the send).
  if (await input.shouldAbort?.()) return 'aborted';
  if (durationMs <= 0) return 'done';

  // Track elapsed from the requested sleep amounts (not a wall clock) so the loop
  // is deterministic under an injected/instant sleep — with a real sleep it still
  // reflects real time, since sleepImpl actually waits that long.
  const pulse = Math.max(500, input.pulseMs);
  let elapsed = 0;
  while (elapsed < durationMs) {
    if (await input.shouldAbort?.()) return 'aborted';

    if (input.enabled) {
      await input.client
        .sendChatAction({ chatId: input.chatId, businessConnectionId: input.businessConnectionId, action: 'typing' })
        .catch(() => undefined);
    }

    const wait = Math.min(pulse, durationMs - elapsed);
    await sleepImpl(wait);
    elapsed += wait;
  }

  return 'done';
}
