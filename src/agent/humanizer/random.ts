import { createHash } from 'node:crypto';

/**
 * Randomization helpers (spec §10). Delays must jitter so they are not
 * fingerprintable, but must NOT be fully deterministic per lead (that would make
 * one lead always see the same pattern). We mix a stable seed with wall-clock +
 * Math.random.
 */

export function hashToInt(seed: string): number {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 8);
  return Number.parseInt(hex, 16);
}

export function seededJitter(seed: string, min: number, max: number): number {
  if (max <= min) return min;
  const n = hashToInt(`${seed}:${Date.now()}:${Math.random()}`);
  return min + (n % (max - min + 1));
}

export function randomInt(min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}
