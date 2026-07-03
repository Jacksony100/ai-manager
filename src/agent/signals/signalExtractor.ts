import { parseBudget } from './budgetParser';
import { parseDeadline } from './deadlineParser';
import { detectObjections } from './objectionDetector';
import { detectBuyingSignals } from './buyingSignalDetector';
import { LeadSignalsSchema, type LeadSignals, type RiskSignal } from './types';

/**
 * Signal extractor (roadmap §3). Deterministic-first: it runs the budget/
 * deadline/objection/buying detectors, adds service + risk signals and the
 * still-missing qualification fields, then validates the whole thing with Zod.
 * The classifier intent is passed in (the classifier already ran upstream).
 */

// NB: JS \b/\w do NOT work on Cyrillic — use substrings or [а-яё] classes.
const SERVICE_PATTERNS: Array<{ re: RegExp; tag: string }> = [
  { re: /лендинг|одностраничник/i, tag: 'landing' },
  { re: /интернет-?магазин|e-?commerce|маркетплейс|товар[а-яё]*\s+продава/i, tag: 'ecommerce' },
  { re: /сайт|веб-?сайт/i, tag: 'website' },
  { re: /\bcrm\b|срм|система\s+учёта|учёт\s+заявок|воронк[а-яё]*\s+продаж/i, tag: 'crm' },
  { re: /(?<![а-яёa-z])бот(?![а-яё])|телеграм-?бот|чат-?бот|voice-?бот/i, tag: 'bot' },
  { re: /mini ?app|мини-?апп|телеграм-?апп/i, tag: 'mini_app' },
  { re: /интеграц|\bapi\b|подключ[а-яё]*\s+(?:crm|платёж|оплат)/i, tag: 'integration' },
  { re: /автоматизац|автоворонк|автоматом/i, tag: 'automation' },
  { re: /маркетинг|реклам|трафик|воронк|продвижен|\bseo\b|таргет/i, tag: 'marketing' },
  { re: /\bai\b|(?<![а-яёa-z])ии(?![а-яё])|нейросет|\bml\b|ai-?агент|ai-?бот/i, tag: 'ai' },
  { re: /личн[а-яё]*\s+кабинет|\bsaas\b|веб-?сервис|платформ/i, tag: 'saas' },
];

const RISK_PATTERNS: Array<{ re: RegExp; tag: RiskSignal }> = [
  { re: /бесит|отвратительн|хамств|позор|ужас[а-яё]*|развод|кинул|обман[а-яё]*|верните\s+деньги/i, tag: 'angry' },
  { re: /верните\s+деньги|возврат\s+средств|\brefund\b|хочу\s+вернуть\s+деньги|отмена\s+оплаты/i, tag: 'refund' },
  { re: /договор|контракт|\bnda\b|юрист|(?<![а-яё])суд(?![а-яё])|претензи|жалоб/i, tag: 'legal' },
  { re: /ты\s+бот|это\s+(?:ии|ai|бот)|какая\s+(?:ты\s+)?модель|ты\s+человек|ты\s+живой/i, tag: 'identity_question' },
  { re: /взлом|ddos|фишинг|вредонос|malware|наркотик|оружие/i, tag: 'unsafe' },
  { re: /казино|ставк[аи]|быстрый\s+заработок|крипто.*доход|\bviagra\b/i, tag: 'spam' },
];

function detectServiceSignals(text: string): string[] {
  const tags = new Set<string>();
  for (const { re, tag } of SERVICE_PATTERNS) {
    if (re.test(text)) tags.add(tag);
  }
  return [...tags];
}

function detectRiskSignals(text: string): RiskSignal[] {
  const tags = new Set<RiskSignal>();
  for (const { re, tag } of RISK_PATTERNS) {
    if (re.test(text)) tags.add(tag);
  }
  return [...tags];
}

export interface ExtractSignalsInput {
  text: string;
  intent: string;
  hasBrief?: boolean;
  hasReceipt?: boolean;
  /** Fields already known about the lead (from the profile/brief) — excluded from missingFields. */
  knownFields?: string[];
}

const QUALIFICATION_FIELDS = ['niche', 'task', 'budget', 'deadline'] as const;

/**
 * Deterministic extraction. Pure. `knownFields` (from the cumulative lead
 * profile) suppress a field from missingFields even when this single message
 * doesn't restate it — so the bot doesn't re-ask what it already knows.
 */
export function extractLeadSignals(input: ExtractSignalsInput): LeadSignals {
  const text = input.text ?? '';
  const budget = parseBudget(text);
  const deadline = parseDeadline(text);
  const serviceSignals = detectServiceSignals(text);
  const objections = detectObjections(text);
  const buyingSignals = detectBuyingSignals(text, { hasBrief: input.hasBrief, hasReceipt: input.hasReceipt });
  const riskSignals = detectRiskSignals(text);

  const known = new Set(input.knownFields ?? []);
  const evidenced = new Set<string>();
  if (budget) evidenced.add('budget');
  if (deadline) evidenced.add('deadline');
  if (serviceSignals.length > 0) evidenced.add('task');
  if (/ниша|бизнес|магазин|школ|кофейн|салон|доставк|клиник|студи|курс|услуг|компани/i.test(text)) {
    evidenced.add('niche');
  }
  const missingFields = QUALIFICATION_FIELDS.filter((f) => !evidenced.has(f) && !known.has(f));

  return LeadSignalsSchema.parse({
    intent: input.intent,
    serviceSignals,
    budget,
    deadline,
    objections,
    buyingSignals,
    riskSignals,
    missingFields,
  });
}
