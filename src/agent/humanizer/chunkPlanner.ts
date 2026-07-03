import { chunkMessage } from '../textFormat';
import { countWords } from './random';
import type { HumanizerScenario } from './types';

/**
 * Human chunk planner (spec §15). `chunkMessage` splits by length; for a live
 * Telegram feel we split by MEANING first (paragraphs → short ack, main point,
 * details, next-step CTA), fall back to length only when a single block is too
 * long, and never send 1-2 word fragments as their own message.
 */

const NO_SPLIT_SCENARIOS: ReadonlySet<HumanizerScenario> = new Set([
  'payment',
  'payment_transfer',
  'identity_sensitive',
  'handoff',
]);

/** Split into meaning blocks: paragraphs first, length fallback per over-long block. */
export function splitByParagraphsAndMeaning(text: string, maxLen: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const blocks = paragraphs.length > 0 ? paragraphs : [trimmed];
  // Any block longer than maxLen falls back to the existing length-based splitter.
  return blocks.flatMap((block) => (block.length <= maxLen ? [block] : chunkMessage(block, maxLen)));
}

/**
 * Merge a genuine fragment (a 1-3 word / very short piece) into an adjacent chunk
 * so no "Ок" / "Да" lands as its own message. A short but complete sentence
 * ("Уточните город, меню и сроки.") is NOT a fragment and stays on its own — so
 * `tiny` requires both a small char count AND few words.
 */
export function mergeTinyChunks(chunks: string[], minLen: number, maxLen: number): string[] {
  const isTiny = (c: string) => c.length < minLen && countWords(c) <= 4;
  const out: string[] = [];
  for (const chunk of chunks) {
    const prev = out[out.length - 1];
    const eitherTiny = isTiny(chunk) || (prev != null && isTiny(prev));
    if (prev != null && eitherTiny && prev.length + chunk.length + 1 <= maxLen) {
      out[out.length - 1] = `${prev}\n${chunk}`;
    } else {
      out.push(chunk);
    }
  }
  return out;
}

export interface PlanHumanChunksInput {
  text: string;
  scenario: HumanizerScenario;
  maxChunkLength: number;
  maxChunks: number;
  chunkingEnabled: boolean;
}

export function planHumanChunks(input: PlanHumanChunksInput): string[] {
  const text = input.text.trim();
  if (!text) return [];
  if (!input.chunkingEnabled) return [text];

  // Payment / identity / handoff must stay a single, exact message.
  if (NO_SPLIT_SCENARIOS.has(input.scenario)) return [text];

  const natural = splitByParagraphsAndMeaning(text, input.maxChunkLength);
  const maxChunks = Math.max(1, input.maxChunks);

  // Respect maxChunks WITHOUT dropping content: fold the overflow into the last
  // allowed chunk rather than truncating.
  let chunks = natural;
  if (chunks.length > maxChunks) {
    const head = chunks.slice(0, maxChunks - 1);
    const tail = chunks.slice(maxChunks - 1).join('\n\n');
    chunks = [...head, tail];
  }

  return mergeTinyChunks(chunks, 42, input.maxChunkLength);
}
