import { env } from '../../config/env';
import type { AiManagerSettings } from '../../settings/settingsService';
import type { HumanizerConfig, HumanizerMode } from './types';

/**
 * Resolve the effective HumanizerConfig from env defaults + saved AI-manager
 * settings (spec §7, §8). Settings win where present so the admin panel can tune
 * behavior without a redeploy; env provides the ranges the UI does not expose.
 */
export function buildHumanizerConfig(settings?: AiManagerSettings | null): HumanizerConfig {
  return {
    enabled: settings?.humanizerEnabled ?? env.HUMANIZER_ENABLED,
    mode: (settings?.humanizerMode ?? env.HUMANIZER_MODE) as HumanizerMode,

    quietWindowMinMs: env.HUMANIZER_QUIET_MIN_MS,
    quietWindowMaxMs:
      settings?.quietWindowSec != null ? settings.quietWindowSec * 1000 : env.HUMANIZER_QUIET_MAX_MS,
    burstWindowMs: env.HUMANIZER_BURST_WINDOW_MS,

    readReceiptsEnabled: settings?.readReceiptsEnabled ?? env.HUMANIZER_READ_RECEIPTS_ENABLED,
    readDelayMinMs: env.HUMANIZER_READ_DELAY_MIN_MS,
    readDelayMaxMs: env.HUMANIZER_READ_DELAY_MAX_MS,

    typingEnabled: settings?.typingIndicatorEnabled ?? env.HUMANIZER_TYPING_ENABLED,
    typingPulseMs: env.HUMANIZER_TYPING_PULSE_MS,
    typingMinMs: env.HUMANIZER_TYPING_MIN_MS,
    typingMaxMs: env.HUMANIZER_TYPING_MAX_MS,

    chunkingEnabled: settings?.messageChunkingEnabled ?? env.HUMANIZER_CHUNKING_ENABLED,
    maxChunks: env.HUMANIZER_MAX_CHUNKS,
    maxChunkLength: settings?.maxChunkLength ?? env.HUMANIZER_MAX_CHUNK_LENGTH,
    interChunkMinMs: env.HUMANIZER_INTER_CHUNK_MIN_MS,
    interChunkMaxMs: env.HUMANIZER_INTER_CHUNK_MAX_MS,

    briefAckMinMs: env.HUMANIZER_BRIEF_ACK_DELAY_MIN_MS,
    briefAckMaxMs: env.HUMANIZER_BRIEF_ACK_DELAY_MAX_MS,
    briefAnalysisMinMs: env.HUMANIZER_BRIEF_ANALYSIS_DELAY_MIN_MS,
    briefAnalysisMaxMs: env.HUMANIZER_BRIEF_ANALYSIS_DELAY_MAX_MS,

    followUpEnabled: settings?.followUpEnabled ?? env.HUMANIZER_FOLLOW_UP_ENABLED,
    followUpDelayMinutes: settings?.followUpDelayMinutes ?? env.HUMANIZER_FOLLOW_UP_DELAY_MINUTES,
    followUpMaxPerLead: settings?.followUpMaxPerLead ?? env.HUMANIZER_FOLLOW_UP_MAX_PER_LEAD,

    nightSlowdownEnabled: env.HUMANIZER_NIGHT_SLOWDOWN_ENABLED,
    timezone: env.HUMANIZER_TIMEZONE,

    customMinMs: (settings?.minAnswerDelaySec ?? env.MIN_DELAY_SECONDS) * 1000,
    customMaxMs: (settings?.maxAnswerDelaySec ?? env.MAX_DELAY_SECONDS) * 1000,
  };
}

/**
 * The behavior profile actually used for a message. `humanizerMode` is the base;
 * `answerSpeedMode` (the existing speed control) overrides it for the fast paths
 * (spec §9.2): instant→off, fast→fast, custom→custom; human_like keeps the base.
 */
export function resolveEffectiveMode(
  config: HumanizerConfig,
  answerSpeedMode?: 'instant' | 'fast' | 'human_like' | 'custom',
): HumanizerMode {
  if (!config.enabled) return 'off';
  if (config.mode === 'off') return 'off';
  if (answerSpeedMode === 'instant') return 'off';
  if (answerSpeedMode === 'fast') return 'fast';
  if (answerSpeedMode === 'custom') return 'custom';
  return config.mode;
}
