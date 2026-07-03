import { resolveEffectiveMode } from './config';
import { planHumanChunks } from './chunkPlanner';
import { planInterChunkDelayMs, planReadDelayMs, planTypingDelayMs } from './timing';
import type { HumanizedChunk, HumanizedSendPlan, HumanizerConfig, HumanizerContext } from './types';

/**
 * Build the concrete send plan the worker replays (spec §16): a read-receipt
 * delay, then a list of chunks each with its own typing time, post-chunk pause
 * and reply-quote flag (only the first chunk quotes the client message). When the
 * humanizer is off — disabled, mode off, OR answerSpeedMode=instant (effective
 * mode off) — it degrades to a single instant chunk = old behavior (review fix:
 * previously an 'instant' speed setting still added read/typing/chunk delays).
 */
export function buildHumanizedSendPlan(input: HumanizerContext, config: HumanizerConfig): HumanizedSendPlan {
  const off = !config.enabled || config.mode === 'off' || resolveEffectiveMode(config, input.answerSpeedMode) === 'off';
  if (off) {
    return {
      scenario: input.scenario,
      purpose: input.purpose,
      readDelayMs: 0,
      chunks: [{ text: input.text, typingDelayMs: 0, pauseAfterMs: 0, replyToMessageId: input.replyToMessageId }],
      totalVisibleDelayMs: 0,
      reason: 'humanizer disabled',
    };
  }

  const chunks = planHumanChunks({
    text: input.text,
    scenario: input.scenario,
    maxChunkLength: input.maxChunkLength ?? config.maxChunkLength,
    maxChunks: config.maxChunks,
    chunkingEnabled: input.messageChunkingEnabled ?? config.chunkingEnabled,
  });

  const readDelayMs = config.readReceiptsEnabled ? planReadDelayMs(input.scenario, config) : 0;

  const plannedChunks: HumanizedChunk[] = chunks.map((chunk, index) => ({
    text: chunk,
    typingDelayMs: planTypingDelayMs({
      text: chunk,
      scenario: input.scenario,
      index,
      totalChunks: chunks.length,
      config,
    }),
    pauseAfterMs: index === chunks.length - 1 ? 0 : planInterChunkDelayMs(input.scenario, config),
    replyToMessageId: index === 0 ? input.replyToMessageId : undefined,
  }));

  return {
    scenario: input.scenario,
    purpose: input.purpose,
    readDelayMs,
    chunks: plannedChunks,
    totalVisibleDelayMs: readDelayMs + plannedChunks.reduce((sum, c) => sum + c.typingDelayMs + c.pauseAfterMs, 0),
    reason: `${input.scenario}/${config.mode}`,
  };
}
