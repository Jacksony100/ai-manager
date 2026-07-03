import type { HumanizerConfig, HumanizerMode, HumanizerScenario } from './types';
import { resolveEffectiveMode } from './config';
import { clamp, countWords, randomInt } from './random';

/**
 * Timing model (spec §9). Every human pause the bot uses is computed here from a
 * scenario + effective mode: the "read + think" queue delay, the quiet window
 * that lets a client finish a burst, the read-receipt delay, per-chunk typing
 * time and the pause between chunks. Pure except for Math.random jitter and an
 * optional wall-clock read for the night slowdown (injectable via `now`).
 */

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

// Per-scenario queue delay windows [minMs, maxMs] by mode (spec §9.1).
export const SCENARIO_QUEUE_RANGES: Record<HumanizerScenario, Record<HumanizerMode, [number, number]>> = {
  greeting: { off: [0, 0], fast: [1_000, 4_000], balanced: [4_000, 14_000], deep: [6_000, 20_000], custom: [0, 0] },
  qualification: { off: [0, 0], fast: [2_000, 8_000], balanced: [10_000, 35_000], deep: [18_000, 55_000], custom: [0, 0] },
  normal_reply: { off: [0, 0], fast: [2_000, 9_000], balanced: [12_000, 45_000], deep: [25_000, 85_000], custom: [0, 0] },
  complex_project: { off: [0, 0], fast: [8_000, 22_000], balanced: [35_000, 120_000], deep: [70_000, 240_000], custom: [0, 0] },
  brief_suggest: { off: [0, 0], fast: [2_000, 7_000], balanced: [8_000, 24_000], deep: [12_000, 40_000], custom: [0, 0] },
  brief_docx_ack: { off: [0, 0], fast: [1_500, 4_000], balanced: [2_500, 9_000], deep: [4_000, 12_000], custom: [0, 0] },
  brief_docx_analysis: { off: [0, 0], fast: [12_000, 35_000], balanced: [35_000, 120_000], deep: [90_000, 240_000], custom: [0, 0] },
  portfolio: { off: [0, 0], fast: [2_000, 8_000], balanced: [8_000, 24_000], deep: [12_000, 35_000], custom: [0, 0] },
  offtopic: { off: [0, 0], fast: [1_000, 5_000], balanced: [6_000, 22_000], deep: [8_000, 28_000], custom: [0, 0] },
  payment: { off: [0, 0], fast: [1_000, 5_000], balanced: [5_000, 18_000], deep: [8_000, 28_000], custom: [0, 0] },
  payment_transfer: { off: [0, 0], fast: [1_000, 5_000], balanced: [5_000, 18_000], deep: [8_000, 28_000], custom: [0, 0] },
  handoff: { off: [0, 0], fast: [1_000, 4_000], balanced: [4_000, 12_000], deep: [6_000, 18_000], custom: [0, 0] },
  follow_up: { off: [0, 0], fast: [0, 0], balanced: [0, 0], deep: [0, 0], custom: [0, 0] },
  identity_sensitive: { off: [0, 0], fast: [1_000, 4_000], balanced: [4_000, 15_000], deep: [7_000, 20_000], custom: [0, 0] },
};

/** Hour (0-23) at the configured timezone. Falls back to local hour on error. */
function hourInTimezone(now: Date, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hour12: false }).formatToParts(now);
    const hour = parts.find((p) => p.type === 'hour')?.value;
    const parsed = hour != null ? Number.parseInt(hour, 10) : NaN;
    return Number.isFinite(parsed) ? parsed % 24 : now.getHours();
  } catch {
    return now.getHours();
  }
}

/** Night / early-morning slowdown factor (spec §32 circadian pacing). */
export function nightSlowdownFactor(config: HumanizerConfig, now?: Date): number {
  if (!config.nightSlowdownEnabled) return 1;
  const hour = hourInTimezone(now ?? new Date(), config.timezone);
  if (hour >= 23 || hour < 8) return 1.8; // deep night — менеджер answers slower
  if (hour < 10) return 1.3; // early morning
  return 1;
}

export interface QueueDelayInput {
  scenario: HumanizerScenario;
  config: HumanizerConfig;
  answerSpeedMode?: 'instant' | 'fast' | 'human_like' | 'custom';
  text?: string;
  now?: Date;
}

/**
 * The "read + think" pause before менеджер starts answering (spec §9.2). instant /
 * off → 0; custom → the operator's min/max; otherwise the scenario window for
 * the effective mode, nudged up for a long message and at night, and capped for
 * payment so a link never waits (spec §2.2).
 */
export function planHumanizerQueueDelayMs(input: QueueDelayInput): number {
  const effMode = resolveEffectiveMode(input.config, input.answerSpeedMode);
  if (effMode === 'off') return 0;

  let base: number;
  if (effMode === 'custom') {
    base = randomInt(input.config.customMinMs, input.config.customMaxMs);
  } else {
    const [min, max] = SCENARIO_QUEUE_RANGES[input.scenario][effMode];
    base = randomInt(min, max);
  }

  // Longer inbound → a touch more think time (proxy for a more involved reply).
  const len = (input.text ?? '').length;
  base += Math.min(8_000, Math.floor(len / 120) * 1_000);

  base = Math.round(base * nightSlowdownFactor(input.config, input.now));

  // Never let payment/transfer wait long, even at night (spec §2.2).
  if (input.scenario === 'payment' || input.scenario === 'payment_transfer') {
    base = Math.min(base, 20_000);
  }
  return Math.max(0, base);
}

export interface QuietWindowInput {
  text: string;
  recentInboundCount: number;
  scenario: HumanizerScenario;
  mode: HumanizerMode;
  minMs: number;
  maxMs: number;
}

/**
 * How long to stay silent so the client can finish a burst (spec §9.3). Grows
 * with the burst size and when the last message looks unfinished ("...", ends on
 * "и"/"или") or is very short. Payment answers get only a token wait.
 */
export function planQuietWindowMs(input: QuietWindowInput): number {
  if (input.mode === 'off') return 0;
  if (input.scenario === 'payment' || input.scenario === 'payment_transfer') return randomInt(700, 2_500);

  const text = input.text.trim();
  // NB: JS `\w`/`\b` do NOT match Cyrillic, so a `\b(и|или)$` boundary silently
  // never fires on Russian. Anchor the connector on start-or-whitespace instead.
  const looksIncomplete = /[,;:]$|\.\.\.$|(?:^|\s)(и|или|ещё|еще|плюс|также|а\s+еще)$/i.test(text);
  const shortMsg = text.length < 24;
  const burstBonus = Math.min(5_000, input.recentInboundCount * 1_200);
  const incompleteBonus = looksIncomplete ? 4_000 : 0;
  const shortBonus = shortMsg ? 2_000 : 0;

  const raw = randomInt(input.minMs, input.maxMs) + burstBonus + incompleteBonus + shortBonus;
  return clamp(raw, input.minMs, Math.max(input.maxMs, raw));
}

export function planReadDelayMs(_scenario: HumanizerScenario, config: HumanizerConfig): number {
  if (!config.readReceiptsEnabled) return 0;
  return randomInt(config.readDelayMinMs, config.readDelayMaxMs);
}

/** Per-scenario typing caps (spec §9.4): payment ≤6s, complex/brief first chunk 4–12s. */
function typingCaps(scenario: HumanizerScenario, index: number, config: HumanizerConfig): [number, number] {
  if (scenario === 'payment' || scenario === 'payment_transfer' || scenario === 'handoff' || scenario === 'identity_sensitive') {
    return [config.typingMinMs, 6_000];
  }
  if ((scenario === 'complex_project' || scenario === 'brief_docx_analysis') && index === 0) {
    return [4_000, 12_000];
  }
  return [config.typingMinMs, config.typingMaxMs];
}

export interface TypingDelayInput {
  text: string;
  scenario: HumanizerScenario;
  index: number;
  totalChunks: number;
  config: HumanizerConfig;
}

/**
 * Time "печатает…" is held for one chunk (spec §9.4). Not the whole queue delay
 * (that was "thinking"); this scales with the chunk's word/char count.
 */
export function planTypingDelayMs(input: TypingDelayInput): number {
  const chars = Math.min(input.text.length, 900);
  const words = countWords(input.text);
  const base = randomInt(500, 1_400);
  const thinking = Math.min(2_500, words * randomInt(25, 65));
  const typing = Math.min(8_000, chars * randomInt(5, 12));
  const [minCap, maxCap] = typingCaps(input.scenario, input.index, input.config);
  return clamp(base + thinking + typing, minCap, maxCap);
}

export function planInterChunkDelayMs(_scenario: HumanizerScenario, config: HumanizerConfig): number {
  return randomInt(config.interChunkMinMs, config.interChunkMaxMs);
}

export function planBriefAckDelayMs(config: HumanizerConfig): number {
  return randomInt(config.briefAckMinMs, config.briefAckMaxMs);
}

export function planBriefAnalysisDelayMs(config: HumanizerConfig): number {
  return randomInt(config.briefAnalysisMinMs, config.briefAnalysisMaxMs);
}
