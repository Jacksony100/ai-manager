import { env } from '../config/env';
import type { AiManagerSettings } from '../settings/settingsService';

export type DelayBucket = 'quick' | 'normal' | 'long' | 'payment' | 'offtopic' | 'complex';

const BUCKETS: Record<DelayBucket, [number, number]> = {
  quick: [60, 180],
  offtopic: [60, 180],
  normal: [60, 420],
  long: [420, 1200],
  payment: [60, 300],
  complex: [600, 1800],
};

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Plan the outbound delay (spec §9). When AI-manager settings are supplied their
 * `answerSpeedMode` wins (instant / fast 1–3s / human-like 3–12s / custom
 * min–max); otherwise the legacy env BOT_DELAY_MODE + MIN/MAX path is used.
 */
export function planDelayMs(bucket: DelayBucket, settings?: AiManagerSettings | null): number {
  if (settings) {
    switch (settings.answerSpeedMode) {
      case 'instant':
        return 0;
      case 'fast':
        return randomInt(1, 3) * 1000;
      case 'human_like': {
        // Quick/payment buckets answer faster; the rest 3–12s.
        const [lo, hi] = bucket === 'payment' || bucket === 'quick' ? [1, 5] : [3, 12];
        return randomInt(lo, hi) * 1000;
      }
      case 'custom': {
        const min = Math.max(0, settings.minAnswerDelaySec);
        const max = Math.max(min, settings.maxAnswerDelaySec);
        return randomInt(min, max) * 1000;
      }
    }
  }

  if (env.BOT_DELAY_MODE === 'instant') return 0;

  const [bucketMin, bucketMax] = BUCKETS[bucket];
  const min = Math.max(bucketMin, env.MIN_DELAY_SECONDS);
  const max = Math.min(Math.max(bucketMax, min), env.MAX_DELAY_SECONDS || bucketMax);
  return randomInt(min, Math.max(min, max)) * 1000;
}
