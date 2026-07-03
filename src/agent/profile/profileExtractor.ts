import type { LeadSignals } from '../signals/types';
import type { LeadProfile, LeadProfilePatch } from './types';

/**
 * Profile extractor (roadmap §2). Turns a message + its extracted signals into a
 * confident-only patch (weak guesses are omitted so the merge preserves prior
 * firm data). Deterministic, Cyrillic-safe.
 */

const BUSINESS_INTENTS = new Set([
  'business_lead',
  'existing_client',
  'price_question',
  'brief_answer',
  'payment_ready',
  'portfolio_request',
]);

// «для» is a ubiquitous preposition — «для нас/меня/клиентов/вас» is NOT a niche.
// Only accept a niche after «для» when the first word is not a pronoun/generic
// noun (otherwise a firm niche would be clobbered by garbage). Explicit «ниша: X»
// is trusted directly.
const NICHE_STOPWORDS = new Set([
  'нас', 'меня', 'вас', 'тебя', 'них', 'себя', 'кого', 'чего', 'того', 'этого', 'всех', 'кого-то',
  'клиентов', 'клиента', 'клиент', 'людей', 'покупателей', 'пользователей', 'заказчиков', 'сотрудников',
  'продаж', 'бизнеса', 'работы', 'проекта', 'сайта', 'компании', 'нас-то', 'заявок', 'заявки', 'меня-то',
  'старта', 'начала', 'теста', 'примера', 'удобства', 'красоты',
]);

function extractNiche(text: string): string | undefined {
  // «ниша - барбершоп» is trusted directly; «сайт для доставки еды» only when the
  // word after «для» is a real niche noun (not a pronoun / generic word).
  const nicheMatch = text.match(/ниша[\s:—-]+([а-яёa-z][а-яёa-z\s-]{2,28})/i);
  const forMatch = text.match(/для\s+([а-яёa-z][а-яёa-z\s-]{2,28})/i);

  const trim = (raw: string): string =>
    raw.trim().split(/\s+(?:и|а|но|чтобы|который|где|заявк|под)\b|[.,!?;]/i)[0].trim();

  if (nicheMatch?.[1]) {
    const cut = trim(nicheMatch[1]);
    if (cut.length >= 3) return cut;
  }
  if (forMatch?.[1]) {
    const cut = trim(forMatch[1]);
    const firstWord = cut.split(/\s+/)[0].toLowerCase();
    if (cut.length >= 4 && !NICHE_STOPWORDS.has(firstWord)) return cut;
  }
  return undefined;
}

function readiness(signals: LeadSignals, intent: string): LeadProfile['sales']['readiness'] | undefined {
  if (signals.buyingSignals.includes('asks_payment') || intent === 'payment_ready') return 'payment_ready';
  if (signals.buyingSignals.includes('ready_to_start')) return 'ready_to_start';
  if (signals.objections.includes('compare_competitors') || signals.objections.includes('thinking') || signals.buyingSignals.includes('asks_cases')) {
    return 'comparing';
  }
  return undefined; // leave existing (default researching)
}

function temperature(signals: LeadSignals, intent: string): LeadProfile['sales']['temperature'] | undefined {
  if (signals.buyingSignals.includes('asks_payment') || signals.buyingSignals.includes('ready_to_start') || intent === 'payment_ready') {
    return 'hot';
  }
  if (
    signals.buyingSignals.includes('asks_price') ||
    signals.buyingSignals.includes('asks_cases') ||
    signals.buyingSignals.includes('sent_brief') ||
    signals.budget
  ) {
    return 'warm';
  }
  return undefined; // leave existing
}

export interface ExtractProfileInput {
  text: string;
  signals: LeadSignals;
  intent: string;
}

export function extractProfilePatch(input: ExtractProfileInput): LeadProfilePatch {
  const { text, signals, intent } = input;
  const patch: LeadProfilePatch = {};

  // --- client / project facts ---
  const niche = extractNiche(text);
  if (niche) patch.client = { niche };

  const project: NonNullable<LeadProfilePatch['project']> = {};
  if (signals.serviceSignals.length > 0) project.serviceType = signals.serviceSignals.join(', ');
  if (signals.budget && signals.budget.confidence >= 0.5) project.budget = signals.budget.raw;
  if (signals.deadline && signals.deadline.confidence >= 0.5) project.deadline = signals.deadline.raw;
  if (BUSINESS_INTENTS.has(intent) && signals.serviceSignals.length > 0 && text.trim().length > 30) {
    project.description = text.trim().slice(0, 400);
  }
  if (/есть\s+(?:сайт|лого|макет|контент|фото|тексты|материал)/i.test(text)) project.hasAssets = true;
  else if (/нет\s+(?:сайта|лого|контента|материал|фото)/i.test(text)) project.hasAssets = false;
  if (/референс|пример[а-яё]*\s+нрав|нравится\s+как\s+у/i.test(text)) project.hasReferences = true;
  if (Object.keys(project).length > 0) patch.project = project;

  // --- sales state ---
  const sales: NonNullable<LeadProfilePatch['sales']> = {};
  const temp = temperature(signals, intent);
  if (temp) sales.temperature = temp;
  const ready = readiness(signals, intent);
  if (ready) sales.readiness = ready;
  if (signals.objections.length > 0) sales.objections = signals.objections;
  if (Object.keys(sales).length > 0) patch.sales = sales;

  // --- conversation memory: what the client just answered → don't re-ask ---
  const answered: string[] = [];
  if (signals.budget) answered.push('budget');
  if (signals.deadline) answered.push('deadline');
  if (niche) answered.push('niche');
  if (signals.serviceSignals.length > 0) answered.push('task');
  if (answered.length > 0) patch.conversation = { answeredQuestions: answered, doNotRepeat: answered };

  return patch;
}
