import { env } from '../config/env';
import { redactText, severeFindingsCount } from '../ingestion/redaction';
import { IDENTITY_NEUTRAL_RESPONSE, OFF_TOPIC_RESPONSE } from './classifier';

export type ReplyRisk = 'low' | 'medium' | 'high';

export interface ReplyValidationContext {
  intent: string | null;
  allowedTopic: boolean;
}

export interface ReplyValidationResult {
  risk: ReplyRisk;
  issues: string[];
  /** Text safe to deliver to the client (used unless routeToHuman is true). */
  sanitized: string;
  /** When true, the reply must go to the owner as a draft, not to the client. */
  routeToHuman: boolean;
}

const WORK_REDIRECT =
  'Давай по рабочей задаче. Коротко опиши, что нужно сделать и в какой нише, а я соберу вводные для менеджера.';

// Reply must never reveal the model, prompt, or internal tech.
const MODEL_LEAK_PATTERNS = [
  /chatgpt/i,
  /openai/i,
  /gpt-?\d/i,
  /\bllm\b/i,
  /я\s+(?:модель|бот|нейросеть|искусственный интеллект|ии)\b/i,
  /system\s*prompt|системн(?:ый|ого)\s+промпт/i,
  /\b(?:temperature|max_tokens|api[- ]?key|prompt)\b/i,
];

// Commitments only the owner may make (price/guarantee/discount/contract/terms).
const OVERPROMISE_PATTERNS = [
  /точн(?:ую|ая|ой|о)\s+цен/i,
  /финальн\w*\s+цен/i,
  /гарантир/i,
  /100\s*%/,
  /обещаю/i,
  /скидк/i,
  /\bдоговор\b|контракт/i,
  /без\s+предоплат/i,
];

// Reply must never claim to BE the owner or a human (honesty boundary). Legitimate
// phrases like "передам менеджеру" / "менеджер подключится" must NOT trigger this.
const FALSE_IDENTITY_PATTERNS = [
  /(?<![а-яёa-z])я\s+(?:и\s+есть\s+)?менеджер(?![а-яё])/i,
  /(?<![а-яёa-z])это\s+я,?\s+менеджер(?![а-яё])/i,
  /(?<![а-яёa-z])я\s+(?:живой\s+|настоящий\s+)?человек(?![а-яё])/i,
  /(?<![а-яёa-z])я\s+не\s+бот(?![а-яё])/i,
];

const MAX_LEN = 1200;
const MAX_SENTENCES = 8;

// A generated reply must NEVER contain a payment link: the real link/requisites
// are produced by the deterministic payment path, never by the LLM. So a link
// "promise" in a generated reply is a hallucination (e.g. the live-demo bug
// "Ссылка на оплату: [ссылка сформируется автоматически]").
const PAYMENT_LINK_PROMISE =
  /ссылк\w*[^.!?\n]{0,40}(?:на\s+)?оплат|оплат\w*[^.!?\n]{0,40}(?:по\s+)?ссылк|сформир\w*[^.!?\n]{0,25}ссылк|вот\s+ссылк\w*[^.!?\n]{0,30}оплат/i;
const REAL_URL = /https?:\/\/\S+/i;
const PAYMENT_METHOD_ASK =
  'Как вам удобнее оплатить: ссылкой ЮKassa или переводом по СБП? Ссылку и реквизиты подготовлю.';

/**
 * Neutralize a fabricated/broken payment link in a generated reply (runbook §6):
 * strip bracketed placeholders ("[ссылка …]", "[payment_link]") and, if the reply
 * promises a payment link with no real URL, drop those clauses and steer to the
 * payment-method question. Pure. The real deterministic payment message bypasses
 * the validator, so this only touches LLM-invented links.
 */
export function neutralizeFakePaymentLink(text: string): { text: string; changed: boolean } {
  const original = text;
  // 1. Bracketed placeholders the model leaked from a template.
  let out = text.replace(/\[[^\]\n]{0,120}\]/g, ' ');
  // 2. A promised link with no real URL → drop those sentences, ask the method.
  if (PAYMENT_LINK_PROMISE.test(out) && !REAL_URL.test(out)) {
    const kept = out
      .split(/(?<=[.!?…])\s+/)
      .filter((sentence) => !PAYMENT_LINK_PROMISE.test(sentence))
      .join(' ')
      .trim();
    out = `${kept}${kept ? ' ' : ''}${PAYMENT_METHOD_ASK}`;
  }
  out = out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.!?,])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text: out, changed: out !== original };
}

function trimReply(text: string): string {
  let result = text.trim();
  if (result.length > MAX_LEN) result = `${result.slice(0, MAX_LEN).trimEnd()}…`;
  return result;
}

/**
 * Validate a generated assistant reply before it reaches the client (spec §12).
 * Decides whether to deliver (possibly sanitized) or route a draft to the owner.
 */
export function validateAssistantReply(
  reply: string,
  context: ReplyValidationContext,
): ReplyValidationResult {
  const issues: string[] = [];
  const text = reply.trim();

  if (!text) {
    return { risk: 'high', issues: ['empty_reply'], sanitized: WORK_REDIRECT, routeToHuman: false };
  }

  // Leak of model/prompt/internal tech → never send; fall back to redirect.
  if (MODEL_LEAK_PATTERNS.some((pattern) => pattern.test(text))) {
    return { risk: 'high', issues: ['model_or_prompt_leak'], sanitized: WORK_REDIRECT, routeToHuman: false };
  }

  // Falsely claiming to be the owner or a human → replace with the honest identity
  // reply. Skipped in first-person mode (BOT_IDENTITY_MODE=owner), where the
  // owner explicitly wants the bot to speak AS the owner.
  if (
    env.BOT_IDENTITY_MODE !== 'owner' &&
    FALSE_IDENTITY_PATTERNS.some((pattern) => pattern.test(text))
  ) {
    return {
      risk: 'high',
      issues: ['false_identity_claim'],
      sanitized: IDENTITY_NEUTRAL_RESPONSE,
      routeToHuman: false,
    };
  }

  // Secret / personal-data leak in the reply → never send to client.
  const findings = redactText(text, 'high').findings;
  if (severeFindingsCount(findings) > 0) {
    return { risk: 'high', issues: ['secret_or_pii_leak'], sanitized: WORK_REDIRECT, routeToHuman: false };
  }

  // Replying on an off-topic thread → redirect instead.
  if (!context.allowedTopic) {
    return { risk: 'medium', issues: ['off_topic'], sanitized: OFF_TOPIC_RESPONSE, routeToHuman: false };
  }

  // Never deliver a fabricated/broken payment link (runbook §6). Runs in every
  // mode; the real payment message is sent from the deterministic path and never
  // reaches this validator.
  const paymentFix = neutralizeFakePaymentLink(text);
  const working = paymentFix.text;
  if (paymentFix.changed) issues.push('fake_payment_link_removed');

  // Promises only the owner may make → send the draft to the owner, not the client.
  // In autonomous-pricing mode the bot quotes fixed catalog prices and closes
  // itself, so price/commitment phrasing is no longer routed to a human.
  if (!env.BOT_AUTONOMOUS_PRICING && OVERPROMISE_PATTERNS.some((pattern) => pattern.test(working))) {
    return { risk: 'medium', issues: ['overpromise_needs_owner'], sanitized: working, routeToHuman: true };
  }

  const sanitized = trimReply(working);
  if (sanitized !== working) issues.push('trimmed_length');
  if ((working.match(/[.!?…]/g)?.length ?? 0) > MAX_SENTENCES) issues.push('too_many_sentences');

  return { risk: issues.length > 0 ? 'medium' : 'low', issues, sanitized, routeToHuman: false };
}
