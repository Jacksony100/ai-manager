import {
  BRIEF_SECTIONS,
  ParsedProjectBriefSchema,
  emptyParsedBrief,
  type ParsedProjectBrief,
  type UrgencyLevel,
} from './briefTypes';

/**
 * Deterministic brief extraction (spec §1.5–§1.6). Given the plain text of a
 * filled brief (numbered `N.M.` questions, one section per `N.`), it attributes
 * answers to sections, maps them onto the structured `ParsedProjectBrief`, and
 * computes completeness meta (confidence / missing / empty / risks / urgency)
 * plus a manager summary and a client reply. It NEVER invents answers: an
 * unanswered question stays undefined and the section is recorded as empty.
 *
 * An optional LLM pass (`extractProjectBriefWithLlm`) can enrich the narrative
 * fields, but the deterministic meta/replies are always recomputed so the result
 * is well-formed even when the LLM is unavailable or returns junk.
 */

interface QuestionBlock {
  section: number;
  q: number;
  questionRaw: string;
  bodyLines: string[];
}

const GUIDANCE_START = /(что\s+написать|почему\s+важно)/i;

/** Strip guidance scaffolding ("Что написать…Почему важно…") + answer labels. */
function cleanAnswer(raw: string): string {
  let s = raw.replace(/\r/g, '');
  // Remove the two guidance sentences the template ships with. They always start
  // with "Что написать" / "Почему важно"; a blank template is ONLY guidance, so
  // the residual is empty (→ unanswered), while a real answer before/after them
  // survives.
  s = s.replace(/что\s+написать\s*:?[\s\S]*?(?=почему\s+важно|$)/gi, ' ');
  s = s.replace(/почему\s+важно\s*:?[\s\S]*$/gi, ' ');
  s = s.replace(/^\s*(ответ|отвечаю|мой\s+ответ)\s*[:\-–—]\s*/i, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (/^[\s\-–—•·.,;:]*$/.test(s)) return '';
  return s.slice(0, 2000);
}

/** Parse the brief text into `${section}.${q}` → answer, plus a raw-answer bag. */
function parseBlocks(text: string): Map<string, string> {
  const lines = text.split('\n');
  const blocks: QuestionBlock[] = [];
  let current: QuestionBlock | null = null;

  const questionRe = /^\s*(\d{1,2})\.(\d{1,2})[.)]?\s*(.*)$/;
  const sectionRe = /^\s*(\d{1,2})\.\s+\D/;
  // Non-numbered section titles that also end a question block (spec §1.5,
  // sections 15–16). Without this the last numbered answer bleeds into them.
  const namedSectionRe = /^\s*(материалы,?\s+которые\s+желательно|итоговый\s+короткий\s+вопрос)/i;

  for (const line of lines) {
    const qm = line.match(questionRe);
    if (qm) {
      current = { section: Number(qm[1]), q: Number(qm[2]), questionRaw: qm[3] ?? '', bodyLines: [] };
      blocks.push(current);
      continue;
    }
    if (sectionRe.test(line) || namedSectionRe.test(line)) {
      // A section header ("3. Цель проекта" / "Итоговый короткий вопрос") —
      // closes the current question block.
      current = null;
      continue;
    }
    if (current) current.bodyLines.push(line);
  }

  const answers = new Map<string, string>();
  for (const block of blocks) {
    let answerSource = block.bodyLines.join('\n');
    // Only capture text the client typed AFTER the question on the same line —
    // after a "?" or a "label: value" colon. The question text itself (which may
    // be a statement without a "?", e.g. "Название компании…") is NEVER treated
    // as an answer, so a blank template stays blank.
    const qMark = block.questionRaw.indexOf('?');
    if (qMark >= 0) {
      answerSource = `${block.questionRaw.slice(qMark + 1)}\n${answerSource}`;
    } else {
      const colon = block.questionRaw.indexOf(':');
      if (colon >= 0 && !GUIDANCE_START.test(block.questionRaw.slice(0, colon))) {
        answerSource = `${block.questionRaw.slice(colon + 1)}\n${answerSource}`;
      }
    }
    const answer = cleanAnswer(answerSource);
    if (answer) answers.set(`${block.section}.${block.q}`, answer);
  }
  return answers;
}

function splitItems(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(/[,\n;]|\s[—–-]\s|·|•|\d\)/)
    .map((x) => x.trim())
    .filter((x) => x.length > 1)
    .slice(0, 30);
  return items.length > 0 ? items : undefined;
}

// ---------------------------------------------------------------------------
// Project-type + complexity detection (spec §1.2). Runs ONLY over answered text
// so a blank template (all guidance) never yields a false project type.
// ---------------------------------------------------------------------------
const TYPE_PATTERNS: Array<[RegExp, string]> = [
  [/интернет-?магазин|e-?commerce|витрин|каталог\s+товар/i, 'Интернет-магазин'],
  [/mini ?app|мини-?апп|mini-?app/i, 'Telegram mini app'],
  [/\bcrm\b|срм|личн\w*\s+кабинет|админ-?панел|кабинет\s+пользовател/i, 'CRM / личный кабинет'],
  [/телеграм-?бот|telegram\s*bot|\bбот\b/i, 'Telegram-бот'],
  [/\bai\b|нейросет|искусственн\w*\s+интеллект|ассистент|gpt/i, 'AI-сервис'],
  [/лендинг|одностраничн|посадочн/i, 'Лендинг'],
  [/редизайн/i, 'Редизайн'],
  [/сайт\s+под\s+ключ|корпоративн\w*\s+сайт|многостраничн|\bсайт\b/i, 'Сайт под ключ'],
  [/интеграц|автоматизац/i, 'Автоматизация / интеграции'],
];

const COMPLEX_PATTERNS =
  /сайт\s+под\s+ключ|интернет-?магазин|\bcrm\b|срм|админ-?панел|личн\w*\s+кабинет|mini ?app|мини-?апп|\bai\b|нейросет|интеграц|редизайн|роли\s+пользовател|оплат|срочн|дедлайн/i;

function detectProjectType(answeredText: string): string | undefined {
  for (const [re, label] of TYPE_PATTERNS) if (re.test(answeredText)) return label;
  return undefined;
}

// ---------------------------------------------------------------------------
// Budget / deadline signal scanning.
// ---------------------------------------------------------------------------
const HARD_DEADLINE = /сегодня|завтра|срочно|\bгорит\b|как\s+можно\s+быстрее|вчера/i;
const SOFT_DEADLINE =
  /дедлайн|срок|запуск|к\s+\d{1,2}[\s.]|к\s+(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр)|через\s+\d+\s*(?:дн|недел|месяц)|до\s+конца/i;
const BUDGET_HINT = /бюджет|₽|руб|тыс|\bк\b|млн|\d{4,}/i;
const READY_TO_PAY = /готов\w*\s+(?:оплат|заплат|плат)|можем\s+стартова|давайте\s+начн/i;

function scanBudgetSignals(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/([^.\n]*\b(?:бюджет|₽|руб|тыс(?:\.|яч)?|млн)\b[^.\n]*)/gi)) {
    const s = m[1].trim();
    if (s.length > 2 && s.length < 200) out.add(s);
  }
  for (const m of text.matchAll(/(\d[\d\s.,]*\s*(?:₽|руб|тыс|к|млн))/gi)) out.add(m[1].trim());
  return [...out].slice(0, 6);
}

function scanDeadlineSignals(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/([^.\n]*\b(?:срок|дедлайн|запуск|сегодня|завтра|срочно)\b[^.\n]*)/gi)) {
    const s = m[1].trim();
    if (s.length > 2 && s.length < 200) out.add(s);
  }
  return [...out].slice(0, 6);
}

// ---------------------------------------------------------------------------
// Field mapping: (section.q) → structured assignment.
// ---------------------------------------------------------------------------
type Draft = Record<string, Record<string, unknown>>;

function put(draft: Draft, group: string, field: string, value: string | undefined): void {
  if (!value) return;
  draft[group] = draft[group] ?? {};
  draft[group][field] = value;
}
function putList(draft: Draft, group: string, field: string, value: string | undefined): void {
  const list = splitItems(value);
  if (!list) return;
  draft[group] = draft[group] ?? {};
  draft[group][field] = list;
}

function mapAnswers(answers: Map<string, string>): Draft {
  const d: Draft = {};
  const a = (key: string) => answers.get(key);

  put(d, 'client', 'name', a('1.1'));
  put(d, 'client', 'contactMethod', a('1.2'));
  put(d, 'client', 'decisionMakers', a('1.3'));

  put(d, 'company', 'name', a('2.1'));
  put(d, 'company', 'description', a('2.2'));
  put(d, 'company', 'region', a('2.3'));
  put(d, 'company', 'targetAudience', a('2.4'));
  put(d, 'company', 'customerPains', a('2.5'));

  put(d, 'project', 'type', a('3.1'));
  put(d, 'project', 'goal', a('3.2'));
  put(d, 'project', 'successCriteria', a('3.3'));
  put(d, 'project', 'currentProblems', a('3.4') ?? a('4.3'));

  put(d, 'design', 'preferredStyle', a('5.1'));
  putList(d, 'design', 'likedReferences', a('5.2'));
  putList(d, 'design', 'dislikedReferences', a('5.3'));
  put(d, 'design', 'brandStyle', a('5.4'));
  put(d, 'design', 'animations', a('5.5'));

  putList(d, 'project', 'pages', a('6.1'));
  putList(d, 'project', 'mainBlocks', a('6.2'));
  put(d, 'project', 'mainAction', a('6.3'));
  putList(d, 'project', 'forms', a('6.4'));

  putList(d, 'functionality', 'required', a('7.1'));
  putList(d, 'functionality', 'adminPanel', a('7.2'));
  putList(d, 'functionality', 'userRoles', a('7.3'));
  putList(d, 'functionality', 'notifications', a('7.4'));
  putList(d, 'functionality', 'payments', a('7.5'));
  putList(d, 'functionality', 'integrations', a('7.6'));

  put(d, 'content', 'hasTexts', a('8.1'));
  put(d, 'content', 'hasPhotoVideo', a('8.2'));
  put(d, 'content', 'needCopywriting', a('8.3'));
  put(d, 'content', 'needImages', a('8.4'));

  putList(d, 'market', 'competitors', a('9.1'));
  put(d, 'market', 'competitorLikes', a('9.2'));
  put(d, 'market', 'competitorDislikes', a('9.3'));
  put(d, 'market', 'differences', a('9.4'));

  put(d, 'technical', 'domain', a('10.1'));
  put(d, 'technical', 'hosting', a('10.2'));
  put(d, 'technical', 'corporateEmail', a('10.3'));
  put(d, 'technical', 'analytics', a('10.4'));
  put(d, 'technical', 'seo', a('10.5'));

  putList(d, 'legal', 'documents', a('11.1'));
  put(d, 'legal', 'requisites', a('11.2'));

  put(d, 'timelineBudget', 'launchDate', a('12.1'));
  put(d, 'timelineBudget', 'importantDates', a('12.2'));
  put(d, 'timelineBudget', 'budget', a('12.3'));
  put(d, 'timelineBudget', 'priority', a('12.4'));

  put(d, 'process', 'approvalFormat', a('13.1'));
  put(d, 'process', 'communicationFrequency', a('13.2'));
  put(d, 'process', 'materialsOwner', a('13.3'));
  put(d, 'process', 'expectedResult', a('13.4'));

  put(d, 'extra', 'mustHave', a('14.1'));
  put(d, 'extra', 'mustNotHave', a('14.2'));
  putList(d, 'extra', 'examples', a('14.3'));
  put(d, 'extra', 'otherImportantInfo', a('14.4'));

  return d;
}

/** Free-form "final summary" (section 16), if the client filled it. */
function extractShortSummary(text: string): string | undefined {
  const idx = text.search(/итоговый\s+короткий\s+вопрос/i);
  if (idx < 0) return undefined;
  let tail = text.slice(idx);
  tail = tail
    .replace(/итоговый\s+короткий\s+вопрос/i, ' ')
    .replace(/опишите\s+проект[\s\S]*?предложени[йя][^.\n]*\.?/i, ' ');
  return cleanAnswer(tail) || undefined;
}

// ---------------------------------------------------------------------------
// Meta computation (confidence / missing / risks / urgency / replies).
// ---------------------------------------------------------------------------
const CRITICAL_CHECKS: Array<{ label: string; has: (b: ParsedProjectBrief) => boolean }> = [
  { label: 'Тип или цель проекта', has: (b) => Boolean(b.project.type || b.project.goal) },
  {
    label: 'Ключевой функционал',
    has: (b) => Boolean(b.functionality.required?.length || b.project.mainAction),
  },
  {
    label: 'Сроки или бюджет',
    has: (b) => Boolean(b.timelineBudget.launchDate || b.timelineBudget.budget),
  },
  {
    label: 'Контакты и кто решает',
    has: (b) => Boolean(b.client.contactMethod || b.client.name || b.client.decisionMakers),
  },
];

function answeredSectionKeys(answers: Map<string, string>, shortSummary?: string): Set<number> {
  const answered = new Set<number>();
  for (const key of answers.keys()) answered.add(Number(key.split('.')[0]));
  if (shortSummary) answered.add(16);
  return answered;
}

const NEXT_QUESTION_BY_FIELD: Record<string, string> = {
  'Тип или цель проекта': 'Что именно нужно сделать и какая главная цель проекта?',
  'Ключевой функционал': 'Какой функционал обязательно нужен на старте?',
  'Сроки или бюджет': 'Когда хотите запустить и какой бюджет комфортен?',
  'Контакты и кто решает': 'Как удобнее держать связь и кто принимает финальное решение?',
};

function buildManagerSummary(brief: ParsedProjectBrief): string {
  const lines: string[] = [];
  const push = (label: string, value?: string | string[]) => {
    if (!value || (Array.isArray(value) && value.length === 0)) return;
    lines.push(`- ${label}: ${Array.isArray(value) ? value.join(', ') : value}`);
  };
  push('Клиент', brief.client.name);
  push('Бизнес', brief.company.name || brief.company.description);
  push('Тип проекта', brief.meta.projectType || brief.project.type);
  push('Цель', brief.project.goal);
  push('Аудитория', brief.company.targetAudience);
  push('Функционал', brief.functionality.required);
  push('Интеграции', brief.functionality.integrations);
  push('Оплаты', brief.functionality.payments);
  push('Сроки', brief.timelineBudget.launchDate || brief.timelineBudget.importantDates);
  push('Бюджет', brief.timelineBudget.budget);
  return lines.join('\n');
}

function buildClientReply(
  brief: ParsedProjectBrief,
  opts: { almostEmpty: boolean; missing: string[] },
): string {
  if (opts.almostEmpty) {
    return (
      'Файл получил, но там почти нет ответов. Давайте так: можно заполнить хотя бы цель проекта, ' +
      'что нужно разработать, функционал, сроки и бюджет. Этого хватит, чтобы я нормально сориентировал вас.'
    );
  }
  if (opts.missing.length > 0) {
    const parts = opts.missing.map((m) => m.toLowerCase());
    return (
      'Бриф посмотрел, основу понял. Не хватает пары вещей, чтобы нормально прикинуть смету: ' +
      `${parts.join(', ')}. Подскажите, пожалуйста, по этим пунктам.`
    );
  }
  const type = brief.meta.projectType || brief.project.type || 'проект';
  return (
    `Бриф посмотрел, задачу понял. По задаче вижу, что нужен ${type.toLowerCase()}. ` +
    'Сейчас соберу предварительную вилку по срокам и бюджету, перед этим уточню пару моментов, чтобы не заложить лишнее.'
  );
}

function computeUrgency(
  brief: ParsedProjectBrief,
  answeredText: string,
  almostEmpty: boolean,
): UrgencyLevel {
  if (HARD_DEADLINE.test(answeredText)) return 'critical';
  const hasDate = Boolean(brief.timelineBudget.launchDate) || SOFT_DEADLINE.test(answeredText);
  const hasBudget = Boolean(brief.timelineBudget.budget) || BUDGET_HINT.test(answeredText);
  if (READY_TO_PAY.test(answeredText)) return 'urgent';
  if (hasDate && hasBudget) return 'urgent';
  if (almostEmpty) return 'warning';
  return 'none';
}

function computeRiskFlags(brief: ParsedProjectBrief, answeredText: string): string[] {
  const flags: string[] = [];
  const hasPayments = Boolean(brief.functionality.payments?.length) || /оплат|платеж|платёж/i.test(answeredText);
  if (hasPayments && !brief.legal.documents?.length) {
    flags.push('Есть оплаты, но не указаны юридические документы');
  }
  if (HARD_DEADLINE.test(answeredText)) flags.push('Жёсткий срок / срочный дедлайн');
  if (!brief.timelineBudget.budget && !BUDGET_HINT.test(answeredText)) flags.push('Бюджет не указан');
  if (brief.functionality.userRoles?.length) flags.push('Нужны роли пользователей — сложность выше');
  if (COMPLEX_PATTERNS.test(answeredText)) flags.push('Сложный проект — оценивать по этапам');
  return [...new Set(flags)].slice(0, 6);
}

/** Concatenate all answered text (never guidance) for keyword scanning. */
function answeredTextOf(answers: Map<string, string>): string {
  return [...answers.values()].join('\n');
}

export interface ExtractedBriefResult {
  brief: ParsedProjectBrief;
  isAlmostEmpty: boolean;
}

/**
 * Deterministic extraction. Always returns a valid ParsedProjectBrief with a
 * fully-populated meta block (confidence/urgency/summary/reply).
 */
export function extractProjectBrief(rawText: string): ExtractedBriefResult {
  const text = (rawText ?? '').replace(/\r\n?/g, '\n');
  const meaningful = text.replace(/\s+/g, '');
  if (meaningful.length < 40) {
    const brief = emptyParsedBrief();
    brief.meta.confidence = 0;
    brief.meta.urgencyLevel = 'warning';
    // Nothing was answered → every critical field is missing.
    brief.meta.missingCriticalFields = CRITICAL_CHECKS.filter((c) => !c.has(brief)).map((c) => c.label);
    brief.meta.nextBestQuestions = brief.meta.missingCriticalFields
      .map((m) => NEXT_QUESTION_BY_FIELD[m])
      .filter(Boolean)
      .slice(0, 4);
    brief.meta.replyToClient = buildClientReply(brief, { almostEmpty: true, missing: [] });
    brief.meta.recommendedNextStep = 'Попросить клиента заполнить ключевые пункты брифа';
    return { brief, isAlmostEmpty: true };
  }

  const answers = parseBlocks(text);
  const shortSummary = extractShortSummary(text);
  const draft = mapAnswers(answers);
  if (shortSummary) put(draft, 'extra', 'shortSummary', shortSummary);

  const answeredText = [answeredTextOf(answers), shortSummary ?? ''].join('\n');

  const answeredSections = answeredSectionKeys(answers, shortSummary);
  const totalSections = 15; // sections 1..14 have questions + section 16 (summary)
  const answeredCount = [...answeredSections].filter((s) => (s >= 1 && s <= 14) || s === 16).length;
  const confidence = Math.min(1, Math.round((answeredCount / totalSections) * 100) / 100);
  const almostEmpty = answeredCount <= 1 || confidence < 0.14;

  // Build + validate the structured brief (schema drops empties / bad values).
  const brief = ParsedProjectBriefSchema.parse({
    ...draft,
    meta: {
      confidence,
      emptySections: [],
      missingCriticalFields: [],
      riskFlags: [],
      budgetSignals: [],
      deadlineSignals: [],
      urgencyLevel: 'none',
      nextBestQuestions: [],
      summaryForManager: '',
      replyToClient: '',
      recommendedNextStep: '',
    },
  });

  brief.meta.projectType = detectProjectType(answeredText);
  brief.meta.emptySections = BRIEF_SECTIONS.filter((s) => !answeredSections.has(s.key)).map((s) => s.title);
  brief.meta.missingCriticalFields = CRITICAL_CHECKS.filter((c) => !c.has(brief)).map((c) => c.label);
  brief.meta.budgetSignals = scanBudgetSignals(answeredText);
  brief.meta.deadlineSignals = scanDeadlineSignals(answeredText);
  brief.meta.riskFlags = computeRiskFlags(brief, answeredText);
  brief.meta.urgencyLevel = computeUrgency(brief, answeredText, almostEmpty);
  brief.meta.nextBestQuestions = brief.meta.missingCriticalFields
    .map((m) => NEXT_QUESTION_BY_FIELD[m])
    .filter(Boolean)
    .slice(0, 4);
  brief.meta.summaryForManager = buildManagerSummary(brief);
  brief.meta.replyToClient = buildClientReply(brief, {
    almostEmpty,
    missing: brief.meta.missingCriticalFields,
  });
  brief.meta.recommendedNextStep = almostEmpty
    ? 'Попросить клиента заполнить ключевые пункты брифа'
    : brief.meta.missingCriticalFields.length > 0
      ? 'Задать точечные вопросы по недостающим пунктам, затем собрать предварительную смету'
      : 'Собрать предварительную вилку сметы и согласовать следующий шаг';

  return { brief, isAlmostEmpty: almostEmpty };
}

// ---------------------------------------------------------------------------
// Optional LLM enrichment (spec §6). Merges LLM narrative fields over the
// deterministic result, then recomputes meta so replies/summary are consistent.
// ---------------------------------------------------------------------------
export const BRIEF_EXTRACTION_SYSTEM_PROMPT = [
  'Ты менеджер студии разработки. Тебе дали текст заполненного клиентом брифа на проект.',
  'Извлеки информацию строго по тому, что реально есть в тексте. Не выдумывай ответы.',
  'Если ответа на пункт нет — оставь поле пустым.',
  'Верни СТРОГО JSON по структуре ParsedProjectBrief (client, company, project, functionality, content, design, market, technical, legal, timelineBudget, process, extra).',
  'Выделяй важные факты, риски, срочность, бюджетные и платёжные сигналы.',
  'Не используй длинное тире, markdown-жирность и декоративные символы.',
].join(' ');

export interface LlmExtractionDeps {
  chat?: (system: string, user: string) => Promise<string>;
}

function extractJsonObject(raw: string): string | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  return start >= 0 && end >= start ? candidate.slice(start, end + 1) : null;
}

/** Merge only string/array leaf values from the LLM result over the base draft. */
function mergeLlmFields(base: ParsedProjectBrief, llm: unknown): ParsedProjectBrief {
  if (!llm || typeof llm !== 'object') return base;
  const groups = [
    'client',
    'company',
    'project',
    'functionality',
    'content',
    'design',
    'market',
    'technical',
    'legal',
    'timelineBudget',
    'process',
    'extra',
  ] as const;
  const draft: Draft = {};
  for (const group of groups) {
    const current = (base as unknown as Record<string, Record<string, unknown>>)[group] ?? {};
    const incoming = (llm as Record<string, unknown>)[group];
    const merged: Record<string, unknown> = { ...current };
    if (incoming && typeof incoming === 'object') {
      for (const [field, value] of Object.entries(incoming as Record<string, unknown>)) {
        if (typeof value === 'string' && value.trim()) merged[field] = value.trim().slice(0, 2000);
        else if (Array.isArray(value)) {
          const list = value.map((v) => String(v).trim()).filter((v) => v.length > 1).slice(0, 30);
          if (list.length) merged[field] = list;
        }
      }
    }
    if (Object.keys(merged).length) draft[group] = merged;
  }
  const parsed = ParsedProjectBriefSchema.safeParse({ ...draft, meta: base.meta });
  return parsed.success ? parsed.data : base;
}

/**
 * LLM-assisted extraction: enrich the deterministic result with the model's
 * narrative fields, then recompute meta. Falls back to the deterministic result
 * on any error / when no chat function is available.
 */
export async function extractProjectBriefWithLlm(
  rawText: string,
  deps: LlmExtractionDeps = {},
): Promise<ExtractedBriefResult> {
  const deterministic = extractProjectBrief(rawText);
  if (!deps.chat || deterministic.isAlmostEmpty) return deterministic;

  try {
    const response = await deps.chat(BRIEF_EXTRACTION_SYSTEM_PROMPT, rawText.slice(0, 12000));
    const json = extractJsonObject(response);
    if (!json) return deterministic;
    const merged = mergeLlmFields(deterministic.brief, JSON.parse(json));
    // Recompute meta from the merged fields (keep deterministic confidence base).
    const answeredText = JSON.stringify(merged).toLowerCase();
    merged.meta.projectType = merged.meta.projectType || detectProjectType(answeredText);
    merged.meta.missingCriticalFields = CRITICAL_CHECKS.filter((c) => !c.has(merged)).map((c) => c.label);
    merged.meta.summaryForManager = buildManagerSummary(merged);
    merged.meta.replyToClient = buildClientReply(merged, {
      almostEmpty: false,
      missing: merged.meta.missingCriticalFields,
    });
    return { brief: merged, isAlmostEmpty: false };
  } catch {
    return deterministic;
  }
}
