import type { ParsedMessage } from './types';
import { detectTags, inferDealStage, inferIntent, type ExampleTag } from './tagging';
import {
  redactText,
  severeFindingsCount,
  type RedactionFinding,
  type RedactLevel,
} from './redaction';

const OWNER_MERGE_WINDOW_MS = 10 * 60 * 1000;
const STALE_REPLY_MS = 48 * 60 * 60 * 1000;
const MIN_REPLY_WORDS = 3;

const ACK_ONLY = /^(?:ок(?:ей|\.)?|окей|да(?:-да)?|понял[аи]?|принял[аи]?|хорошо|спасибо|ага|угу|\+|плюс|ладно|договорились|супер|отлично)[\s.!)]*$/i;
const PROFANITY = /\b(?:бля|сук[аи]|ху[йя]|пизд|еба|нахуй|мудак|долбо)/i;

export type ExampleAction = 'keep' | 'needs_review';

export interface ExamplePair {
  userMessage: string;
  ownerReply: string;
  tags: ExampleTag[];
  userIntent: string;
  dealStage: string;
  qualityScore: number;
  safetyScore: number;
  action: ExampleAction;
  sourceChatId: string | null;
  findings: RedactionFinding[];
}

export interface BuildPairsOptions {
  sourceChatId?: string | null;
  redactLevel?: RedactLevel;
}

function joinTexts(messages: ParsedMessage[]): string {
  return messages
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join('\n');
}

function lastDate(messages: ParsedMessage[]): Date | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].date) return messages[i].date;
  }
  return null;
}

function clamp(value: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, value));
}

function scoreQuality(reply: string, tags: ExampleTag[], gapMs: number | null): number {
  let score = 0.6;
  if (reply.includes('?')) score += 0.1;
  if (reply.length >= 40 && reply.length <= 600) score += 0.1;
  if (tags.some((tag) => ['price_question', 'payment', 'brief_question', 'objection_expensive'].includes(tag))) {
    score += 0.1;
  }
  if (gapMs !== null && gapMs > STALE_REPLY_MS) score -= 0.3;
  return clamp(Number(score.toFixed(2)));
}

/**
 * Collapse a chronologically ordered message stream into
 * "contact message(s) -> owner reply" training pairs.
 *
 * Rules (per spec §7):
 *  - consecutive contact messages are merged into one block;
 *  - the nearest following owner reply is taken; consecutive owner messages
 *    within 10 minutes are merged;
 *  - replies < 3 words or pure acknowledgements ("ок", "да", "понял") are dropped;
 *  - a >48h gap lowers the quality score;
 *  - profanity / severe redaction findings flag the pair as needs_review.
 */
export function buildExamplePairs(messages: ParsedMessage[], options: BuildPairsOptions = {}): ExamplePair[] {
  const level: RedactLevel = options.redactLevel ?? 'medium';
  const sourceChatId = options.sourceChatId ?? null;
  const stream = messages.filter((message) => message.direction !== 'system');
  const pairs: ExamplePair[] = [];

  let i = 0;
  while (i < stream.length) {
    // Skip owner messages that have no preceding contact block.
    if (stream[i].direction === 'owner') {
      i += 1;
      continue;
    }

    // Collect a contact block.
    const contactBlock: ParsedMessage[] = [];
    while (i < stream.length && stream[i].direction === 'contact') {
      contactBlock.push(stream[i]);
      i += 1;
    }
    if (contactBlock.length === 0) {
      i += 1;
      continue;
    }

    // Collect the following owner reply (merge consecutive within the window).
    const ownerBlock: ParsedMessage[] = [];
    let prevOwnerDate: Date | null = null;
    while (i < stream.length && stream[i].direction === 'owner') {
      const current = stream[i];
      if (
        ownerBlock.length > 0 &&
        prevOwnerDate &&
        current.date &&
        current.date.getTime() - prevOwnerDate.getTime() > OWNER_MERGE_WINDOW_MS
      ) {
        break;
      }
      ownerBlock.push(current);
      prevOwnerDate = current.date ?? prevOwnerDate;
      i += 1;
    }

    if (ownerBlock.length === 0) continue;

    const rawUser = joinTexts(contactBlock);
    const rawOwner = joinTexts(ownerBlock);
    if (!rawUser || !rawOwner) continue;

    const trimmedOwner = rawOwner.trim();
    if (ACK_ONLY.test(trimmedOwner)) continue;
    if (trimmedOwner.split(/\s+/).filter(Boolean).length < MIN_REPLY_WORDS) continue;

    const userRedacted = redactText(rawUser, level);
    const ownerRedacted = redactText(rawOwner, level);
    const findings = [...userRedacted.findings, ...ownerRedacted.findings];

    const tags = detectTags(userRedacted.text, ownerRedacted.text);
    const contactDate = lastDate(contactBlock);
    const ownerDate = ownerBlock[0]?.date ?? null;
    const gapMs = contactDate && ownerDate ? ownerDate.getTime() - contactDate.getTime() : null;

    const severe = severeFindingsCount(findings);
    const profane = PROFANITY.test(rawOwner) || PROFANITY.test(rawUser);
    const needsReview = severe > 0 || profane;

    pairs.push({
      userMessage: userRedacted.text,
      ownerReply: ownerRedacted.text,
      tags,
      userIntent: inferIntent(tags),
      dealStage: inferDealStage(tags),
      qualityScore: scoreQuality(ownerRedacted.text, tags, gapMs),
      safetyScore: needsReview ? 0.3 : findings.length > 0 ? 0.7 : 1,
      action: needsReview ? 'needs_review' : 'keep',
      sourceChatId,
      findings,
    });
  }

  return pairs;
}
