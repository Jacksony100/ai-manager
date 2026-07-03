import type { ClassificationResult } from './classifier';
import {
  severityRank,
  type UrgentSettings,
  type UrgentSeverity,
} from '../settings/settingsService';

/**
 * Deterministic urgent-intervention detector (spec §10, §11). Pure and fully
 * testable: given the message, its classification, recent history and the
 * thresholds, it returns the single highest-severity trigger that fired. The
 * caller (inboundHandler) decides how to record/notify/pause from the result.
 */

export interface UrgencyResult {
  urgent: boolean;
  severity: UrgentSeverity;
  trigger: string;
  reason: string;
  shouldPauseAutopilot: boolean;
  shouldNotifyAdmin: boolean;
}

export interface UrgentContextMessage {
  role: string;
  text: string;
  createdAt: Date;
}

export interface DetectUrgencyInput {
  text: string;
  classification: ClassificationResult;
  recentMessages: UrgentContextMessage[];
  /** Optional signal from the receipt/payment pipeline (e.g. amount/recipient mismatch). */
  paymentOrReceiptContext?: { receiptMismatch?: boolean; systemError?: boolean } | null;
  settings: UrgentSettings;
  now?: Date;
}

interface Candidate {
  severity: UrgentSeverity;
  trigger: string;
  reason: string;
}

// --- Critical -------------------------------------------------------------
const HUMAN_REQUEST =
  /позов(?:и|ите)?\s+(?:менеджер|человек|менеджер)|дайте\s+менеджер|можно\s+с\s+человеком|хочу\s+(?:лично|поговорить лично|с человеком)|свяжитесь\s+срочно|соедините\s+с\s+(?:человек|менеджер|менеджер)|нужен\s+(?:живой человек|менеджер|человек)/i;
// NB: JS \b is ASCII-only, so Cyrillic word-boundary anchors silently never
// match — units that need a boundary use an explicit "not a Cyrillic letter"
// lookahead instead. 'кинул'/bare 'развод' were dropped (too many innocent
// senses: "кинул ссылку", "бракоразвод") to avoid false critical pauses.
const COMPLAINT =
  /жалоб|претензи|обман|верните деньги|верну[а-яё]*\s+деньг|роспотреб|плохой сервис|отврати|мошенн|развод[а-яё]*\s+на\s+деньг|в\s+суд(?![а-яё])|подам\s+в\s+суд|через\s+суд|подать\s+иск|недовол/i;
const PAYMENT_CONFLICT =
  /оплатил.{0,30}(?:не вид|не пришл|не получ|не подтверд)|деньги\s+списал|списал[аи]?\s+деньг|ссылка\s+не\s+работает|не\s+прош(?:ла|ёл|ел)\s+(?:оплат|платеж|платёж)|оплата\s+не\s+прош|платеж\s+не\s+про|деньги\s+ушл/i;
const LEGAL =
  /договор|контракт|\bnda\b|соглашени[ея]\s+о\s+нераз|юридическ|закрывающ|акт\s+выполнен|счёт-фактур|счет-фактур|бухгалтер|официальн(?:ый|ое)\s+(?:договор|счёт|счет)/i;

// --- Urgent ---------------------------------------------------------------
// NB: JS \b is ASCII-only, so Cyrillic boundaries use explicit "not a Cyrillic
// letter" guards. "горит" is a common slang for urgent; "сегодня"/"завтра" are
// NOT urgent on their own (they appear in ordinary scheduling) — they only fire
// via HARD_LAUNCH when paired with a launch/deadline cue.
const DEADLINE =
  /срочно|(?<![а-яё])горит(?![а-яё])|нужно\s+(?:сейчас|прямо сейчас|уже)|надо\s+быстро|нужно\s+быстро|побыстрее|до\s+вечера|до\s+конца\s+дня|как\s+можно\s+быстрее|дедлайн|ещё\s+вчера|надо\s+вчера/i;
// A "today/tomorrow" LAUNCH/deadline (not a bare mention). Requires a launch or
// urgency cue near the day word, so "созвонимся завтра" / "напишу вам завтра"
// do NOT fire, but "надо запустить завтра" / "сдать сегодня" do.
const HARD_LAUNCH =
  /(?:запуск[а-яё]*|запуст[а-яё]*|стартова[а-яё]*|сдать|сдач[а-яё]*|успе[а-яё]*|готов[а-яё]*\s+к)[\s\S]{0,25}?(?<![а-яё])(?:завтра|послезавтра|сегодня)(?![а-яё])|(?<![а-яё])(?:завтра|послезавтра|сегодня)(?![а-яё])[\s\S]{0,20}?(?:дедлайн|запуск|сдач|горит|кровь\s+из\s+носу)/i;
const READY_TO_PAY =
  /готов[а]?\s+(?:оплат|заплат|плат)|давайте\s+сч[ёе]т|выставите\s+сч[ёе]т|давайте\s+ссылку|куда\s+(?:переводить|платить|перевести)|как\s+оплатить|где\s+(?:оплат|платить)|хочу\s+оплатить/i;

// --- Brief-related (spec §4, §10.6) ---------------------------------------
// Client actually filled/sent the brief → hot lead. NB: we do NOT match a bare
// "когда смета/оценка/ответ" here — that is a plain "when will you answer"
// question, not a filled brief (would misattribute + spam the admin).
const BRIEF_FILLED =
  /заполнил\w*\s+бриф|бриф\s+заполн|(?:отправил|скинул|прислал|вот|заполнил)\s+(?:вам\s+)?бриф|бриф\s+(?:отправ|скин|присл|готов)/i;
// Client sent a payment receipt → hot payment signal (needs quick confirmation).
const RECEIPT_SENT =
  /(?:отправил|скинул|прислал|вот|кинул|отправила)\s+(?:вам\s+)?чек|чек\s+(?:отправ|скин|присл|готов|прикреп)|оплатил\w*\s+и\s+(?:отправ|скин|присл)/i;
// The client can't open / we couldn't read the brief file → system-level critical.
const BRIEF_FILE_BROKEN =
  /файл\s+не\s+(?:открыва|чита|груз|скачив)|не\s+могу\s+открыть\s+файл|бриф\s+не\s+(?:открыва|чита|груз)|документ\s+не\s+открыва|не\s+открывается\s+файл/i;
// Client complains about silence while waiting → escalate as repeated/waiting.
const SILENCE =
  /почему\s+(?:вы|ты)?\s*молч|вы\s+там\s+(?:жив|есть)|есть\s+тут\s+кто|куда\s+(?:вы\s+)?пропал|ау[,!\s]|вы\s+меня\s+слышите/i;

// --- Final-hardening signals (08 spec §5) ---------------------------------
// Payment already made / wants requisites → hot payment signal.
const PAYMENT_IN_PROGRESS =
  /(?<![а-яё])оплатил[аи]?(?![а-яё])|перев[её]л\s+(?:деньг|оплат|сумм|вам)|скинул\s+(?:деньг|оплат)|(?<![а-яё])реквизит/i;
// Bare "чек"/"квитанция" mention = payment-relevant (Cyrillic + hyphen safe, so
// "чек-лист"/"чеки" do not match).
const RECEIPT_MENTION = /(?<![а-яёa-z])чек(?![а-яёa-z-])|квитанц/i;
// Something is broken / the bot is dumb → warning (repeated escalates elsewhere).
const SOMETHING_BROKEN =
  /бот\s+тупит|(?<![а-яё])тупит|глючит|зависа|не\s+отвеча|не\s+работает(?!\s+ссылк)|не\s+грузит|ничего\s+не\s+работает/i;
// Cancellation / churn risk.
const CANCELLATION =
  /отменя|отмена\s+заказ|хотим\s+отмен|передумал|больше\s+не\s+нужно|не\s+будем\s+делать/i;
// Client flags themselves / the project as important. NB: Cyrillic suffixes use
// [а-яё]* (ASCII \w never matches Cyrillic, so "важн\w*" can't reach "важный").
const IMPORTANT_CLIENT =
  /важн[а-яё]*\s+клиент|крупн[а-яё]*\s+клиент|(?<![а-яёa-z])vip(?![а-яёa-z])|очень\s+важн[а-яё]*\s+(?:проект|заказ)/i;

// --- Warning --------------------------------------------------------------
const DISCOUNT_GUARANTEE =
  /скидк|финальн\w*\s+цен|точн\w*\s+цен|гаранти|дешевле|торг|бесплатно сделаете/i;
const NONSTANDARD =
  /нестандартн|сложн\w*\s+интеграц|кастомн\w*\s+интеграц|особые\s+требован|индивидуальн\w*\s+интеграц/i;
const VIP =
  /партн[её]рств|\bоптом\b|франшиз|инвест|крупный\s+проект|сеть\s+(?:магазин|филиал|салон)|несколько\s+филиал|для\s+холдинг/i;

const COMMERCIAL_INTENTS = new Set(['business_lead', 'price_question', 'payment_ready', 'brief_answer']);

/** Extract the largest RUB amount referenced in the text (300к / 500 тыс / 2 млн / 300000). */
export function parseBudgetRub(text: string): number | null {
  const lower = text.toLowerCase();
  let max = 0;
  const num = (s: string): number => Number(s.replace(/[\s]/g, '')) || 0;

  // NB: JS \b / \w only cover ASCII, so Cyrillic unit suffixes are matched
  // explicitly (a bare "к"/"k" must not be part of a longer word).
  for (const m of lower.matchAll(/(\d[\d\s]*)\s*(?:млн[а-яё.]*|миллион[а-яё]*)/g)) max = Math.max(max, num(m[1]) * 1_000_000);
  for (const m of lower.matchAll(/(\d[\d\s]*)\s*(?:тыс[а-яё.]*|тысяч[а-яё]*|[кk](?![а-яёa-z]))/g)) max = Math.max(max, num(m[1]) * 1000);
  // Bare grouped numbers >= 1000 ("300 000", "150000"). Requires 4+ digits so a
  // phone-like token won't count unless it's genuinely a large number.
  for (const m of lower.matchAll(/\b(\d{1,3}(?:[\s]\d{3})+|\d{4,7})\b/g)) {
    const v = num(m[1]);
    if (v >= 1000) max = Math.max(max, v);
  }
  return max > 0 ? max : null;
}

/** Count trailing unanswered client messages (spec §11 repeated-messages). */
export function countRepeatedClientMessages(
  recent: UrgentContextMessage[],
  now: Date,
  windowMinutes: number,
): number {
  const windowMs = windowMinutes * 60_000;
  let count = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const m = recent[i];
    if (m.role === 'assistant' || m.role === 'admin') break;
    if (m.role !== 'user') continue;
    if (now.getTime() - new Date(m.createdAt).getTime() > windowMs) break;
    count += 1;
  }
  // + the current inbound message (not included in `recent`).
  return count + 1;
}

export function detectUrgency(input: DetectUrgencyInput): UrgencyResult {
  const { text, classification, settings } = input;
  const now = input.now ?? new Date();
  const candidates: Candidate[] = [];

  // ---- Critical ----
  if (input.paymentOrReceiptContext?.receiptMismatch) {
    candidates.push({ severity: 'critical', trigger: 'receipt_mismatch', reason: 'Чек не сходится по сумме/получателю' });
  }
  if (input.paymentOrReceiptContext?.systemError) {
    candidates.push({ severity: 'critical', trigger: 'system_error', reason: 'Системная ошибка при обработке диалога/оплаты' });
  }
  if (HUMAN_REQUEST.test(text)) {
    candidates.push({ severity: 'critical', trigger: 'human_request', reason: 'Клиент просит подключить человека/менеджера' });
  }
  if (COMPLAINT.test(text)) {
    candidates.push({ severity: 'critical', trigger: 'complaint', reason: 'Жалоба/конфликт/возврат денег' });
  }
  if (PAYMENT_CONFLICT.test(text)) {
    candidates.push({ severity: 'critical', trigger: 'payment_issue', reason: 'Клиент пишет о проблеме с оплатой' });
  }
  if (LEGAL.test(text)) {
    candidates.push({ severity: 'critical', trigger: 'human_request', reason: 'Договор/NDA/закрывающие документы — нужен менеджер' });
  }
  if (BRIEF_FILE_BROKEN.test(text)) {
    candidates.push({ severity: 'critical', trigger: 'system_error', reason: 'Проблема с файлом брифа (не открывается/не читается)' });
  }

  // ---- Urgent ----
  if (DEADLINE.test(text) || HARD_LAUNCH.test(text)) {
    candidates.push({ severity: 'urgent', trigger: 'deadline', reason: 'Горящий срок / нужно срочно' });
  }
  if (READY_TO_PAY.test(text)) {
    candidates.push({ severity: 'urgent', trigger: 'hot_lead', reason: 'Клиент готов платить прямо сейчас' });
  }
  if (BRIEF_FILLED.test(text)) {
    candidates.push({ severity: 'urgent', trigger: 'hot_lead', reason: 'Клиент заполнил бриф и ждёт оценку' });
  }
  if (RECEIPT_SENT.test(text) || RECEIPT_MENTION.test(text) || PAYMENT_IN_PROGRESS.test(text)) {
    candidates.push({ severity: 'urgent', trigger: 'hot_lead', reason: 'Платёжный сигнал: чек/оплата/реквизиты — нужна быстрая сверка' });
  }
  if (SILENCE.test(text)) {
    candidates.push({ severity: 'urgent', trigger: 'repeated_messages', reason: 'Клиент ждёт ответа и спрашивает, почему тишина' });
  }
  const budget = parseBudgetRub(text);
  if (settings.urgentHotLeadBudgetRub && budget && budget >= settings.urgentHotLeadBudgetRub) {
    candidates.push({
      severity: 'urgent',
      trigger: 'hot_lead',
      reason: `Крупный бюджет: ~${budget.toLocaleString('ru-RU')} ₽`,
    });
  }
  const repeated = countRepeatedClientMessages(input.recentMessages, now, settings.urgentRepeatedMessagesWindowMinutes);
  if (repeated >= settings.urgentRepeatedMessagesCount) {
    candidates.push({
      severity: 'urgent',
      trigger: 'repeated_messages',
      reason: `Клиент пишет подряд (${repeated}) без ответа`,
    });
  }
  if (
    classification.confidence < 0.5 &&
    classification.allowedTopic &&
    COMMERCIAL_INTENTS.has(classification.intent) &&
    // Exclude the SAFE_CLASSIFICATION fallback (confidence 0.4, reason mentions
    // "fallback") — otherwise a no-LLM/degraded deployment would flag EVERY
    // business message as low-confidence urgent and spam the admin.
    !/fallback/i.test(classification.reason)
  ) {
    candidates.push({
      severity: 'urgent',
      trigger: 'low_confidence',
      reason: 'Низкая уверенность по коммерчески важному вопросу',
    });
  }

  // ---- Warning ----
  if (DISCOUNT_GUARANTEE.test(text)) {
    candidates.push({ severity: 'warning', trigger: 'complaint', reason: 'Просит скидку/гарантию/финальную цену' });
  }
  if (NONSTANDARD.test(text)) {
    candidates.push({ severity: 'warning', trigger: 'low_confidence', reason: 'Нестандартная интеграция/требования' });
  }
  if (VIP.test(text) || IMPORTANT_CLIENT.test(text)) {
    candidates.push({ severity: 'warning', trigger: 'vip', reason: 'Возможный VIP / важный клиент / партнёрство' });
  }
  if (SOMETHING_BROKEN.test(text)) {
    candidates.push({ severity: 'warning', trigger: 'system_error', reason: 'Клиент пишет, что что-то не работает / бот тупит' });
  }
  if (CANCELLATION.test(text)) {
    candidates.push({ severity: 'warning', trigger: 'complaint', reason: 'Клиент хочет отменить / передумал' });
  }
  if ((text.match(/\?/g)?.length ?? 0) >= 3) {
    candidates.push({ severity: 'warning', trigger: 'repeated_messages', reason: 'Много вопросов подряд в одном сообщении' });
  }

  // ---- Custom keywords ----
  const lower = text.toLowerCase();
  for (const kw of settings.urgentKeywords) {
    const k = kw.trim().toLowerCase();
    if (k && lower.includes(k)) {
      candidates.push({ severity: 'urgent', trigger: 'keyword', reason: `Ключевое слово: «${kw.trim()}»` });
      break;
    }
  }

  if (candidates.length === 0) {
    return {
      urgent: false,
      severity: 'info',
      trigger: 'none',
      reason: '',
      shouldPauseAutopilot: false,
      shouldNotifyAdmin: false,
    };
  }

  const best = candidates.reduce((a, b) => (severityRank(b.severity) > severityRank(a.severity) ? b : a));
  const meetsMin = severityRank(best.severity) >= severityRank(settings.urgentMinSeverityToNotify);

  return {
    urgent: true,
    severity: best.severity,
    trigger: best.trigger,
    reason: best.reason,
    shouldPauseAutopilot: best.severity === 'critical' && settings.urgentPauseAutopilotOnCritical,
    shouldNotifyAdmin: meetsMin,
  };
}
