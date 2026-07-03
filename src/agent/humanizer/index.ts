import { resolveEffectiveMode } from './config';
import { planHumanizerQueueDelayMs, planQuietWindowMs } from './timing';
import type { HumanizerConfig, HumanizerMode, HumanizerScenario } from './types';

/**
 * Public Humanizer API (spec §4). Re-exports the pieces the queue, worker, brief
 * flow and tests need, plus `planQueueTiming`, the single entry the scheduler
 * uses to turn a scenario + config into the BullMQ delay (think pause + quiet
 * window).
 */

export * from './types';
export { buildHumanizerConfig, resolveEffectiveMode } from './config';
export { scenarioFromInput } from './scenario';
export { buildHumanizedSendPlan } from './sendPlan';
export { planHumanChunks, splitByParagraphsAndMeaning, mergeTinyChunks } from './chunkPlanner';
export { waitWithTyping, type TypingClient } from './typing';
export { maybeMarkRead } from './readReceipt';
export { shouldAbortHumanizedSend } from './staleGuard';
export { recordHumanizerEvent, recordHumanizerPlan, type HumanizerEventType } from './telemetry';
export {
  scheduleFollowUpAfterAssistantReply,
  shouldSkipStaleFollowUp,
  isFollowUpEligible,
  followUpTemplateKey,
  type FollowUpScheduleRequest,
} from './followUp';
export { shouldDebounceExistingJob, type DebounceJobView } from './burst';
export { humanizeText, countAiTells, AI_TELL_PHRASES } from './humanizeText';
export {
  sleep,
  nightSlowdownFactor,
  planBriefAckDelayMs,
  planBriefAnalysisDelayMs,
  planHumanizerQueueDelayMs,
  planQuietWindowMs,
  planTypingDelayMs,
  SCENARIO_QUEUE_RANGES,
} from './timing';
export { randomInt, clamp, countWords } from './random';

export interface QueueTimingInput {
  scenario: HumanizerScenario;
  config: HumanizerConfig;
  answerSpeedMode?: 'instant' | 'fast' | 'human_like' | 'custom';
  text?: string;
  recentInboundCount?: number;
  now?: Date;
}

export interface QueueTimingResult {
  queueDelayMs: number;
  quietWindowMs: number;
  totalDelayMs: number;
  effMode: HumanizerMode;
}

/**
 * The BullMQ delay for an outbound job: the "read + think" pause plus the quiet
 * window that lets a client finish a burst. `customDelayMs` (follow-up / brief)
 * bypasses this in the queue.
 */
export function planQueueTiming(input: QueueTimingInput): QueueTimingResult {
  const effMode = resolveEffectiveMode(input.config, input.answerSpeedMode);
  const queueDelayMs = planHumanizerQueueDelayMs({
    scenario: input.scenario,
    config: input.config,
    answerSpeedMode: input.answerSpeedMode,
    text: input.text,
    now: input.now,
  });
  const quietWindowMs = planQuietWindowMs({
    text: input.text ?? '',
    recentInboundCount: input.recentInboundCount ?? 0,
    scenario: input.scenario,
    mode: effMode,
    minMs: input.config.quietWindowMinMs,
    maxMs: input.config.quietWindowMaxMs,
  });
  return { queueDelayMs, quietWindowMs, totalDelayMs: queueDelayMs + quietWindowMs, effMode };
}
