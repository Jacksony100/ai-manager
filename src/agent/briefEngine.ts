import type { Brief } from '@prisma/client';

export type BriefDraft = Pick<
  Brief,
  | 'niche'
  | 'task'
  | 'websiteOrSocials'
  | 'references'
  | 'problem'
  | 'desiredResult'
  | 'timeline'
  | 'budget'
  | 'decisionMaker'
>;

type BriefMessageInput = string | { text: string };

export const BRIEF_FIELD_LABELS: Record<keyof BriefDraft, string> = {
  niche: 'ниша/бизнес',
  task: 'что нужно сделать',
  websiteOrSocials: 'сайт/соцсети/референсы',
  references: 'референсы',
  problem: 'главная проблема',
  desiredResult: 'желаемый результат',
  timeline: 'сроки',
  budget: 'бюджет',
  decisionMaker: 'кто принимает решение',
};

function asText(messages: BriefMessageInput[]): string {
  return messages.map((message) => (typeof message === 'string' ? message : message.text)).join('\n');
}

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    const value = match?.[1]?.trim();
    if (value) return value.slice(0, 500);
  }
  return null;
}

export function extractBriefFields(messages: BriefMessageInput[]): Partial<Brief> {
  const text = asText(messages);
  const lower = text.toLowerCase();
  const patch: Partial<Brief> = {};

  patch.budget = firstMatch(text, [
    /(?:бюджет|готов[а-я\s]*вложить|планирую)\s*[:-]?\s*([0-9][0-9\s.,]*(?:к|k|тыс|руб|₽)?)/i,
    /([0-9][0-9\s.,]*(?:к|k|тыс|руб|₽))\s*(?:на проект|бюджет)?/i,
  ]);

  patch.timeline = firstMatch(text, [
    /(?:срок|дедлайн|нужно к|запустить к)\s*[:-]?\s*([^\n.]+)/i,
    /(за\s+\d+\s*(?:дн|недел|месяц)[^\n.]*)/i,
  ]);

  patch.websiteOrSocials = firstMatch(text, [
    /((?:https?:\/\/|www\.)[^\s]+)/i,
    /(?:сайт|соцсети|телеграм|instagram|vk|вк)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  patch.references = firstMatch(text, [
    /(?:референс|пример|нравится как)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  patch.decisionMaker = firstMatch(text, [
    /(?:решение принимает|принимаю решение|лпр|согласует)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  patch.problem = firstMatch(text, [
    /(?:проблема|болит|не работает|сложно|мешает)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  patch.desiredResult = firstMatch(text, [
    /(?:хочу|нужно чтобы|результат|цель)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  patch.task = firstMatch(text, [
    /(?:нужно|надо|хочу|задача)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  // Phrases like "нужно за 2 недели, бюджет до 60к" should not become the
  // project task just because they follow the word "нужно". If the extracted
  // task looks like timing/budget only, replace it with the concrete service
  // detected in the full message.
  const taskLooksLikeOnlyTimingOrBudget =
    Boolean(patch.task) &&
    /(?:за\s+\d+\s*(?:дн|недел|месяц)|бюджет|до\s+\d|\d+\s*(?:к|k|тыс|руб|₽))/i.test(patch.task ?? '') &&
    !/crm|срм|сайт|лендинг|бот|telegram|телеграм|автоматизац|интеграц/i.test(patch.task ?? '');

  if (/crm|срм/i.test(lower) && (!patch.task || taskLooksLikeOnlyTimingOrBudget)) patch.task = 'CRM/учёт заявок';
  if (/сайт|лендинг/i.test(lower) && (!patch.task || taskLooksLikeOnlyTimingOrBudget)) patch.task = 'сайт или лендинг';
  if (/бот|telegram|телеграм/i.test(lower) && (!patch.task || taskLooksLikeOnlyTimingOrBudget)) patch.task = 'бот или Telegram-автоматизация';
  if (/автоматизац/i.test(lower) && (!patch.task || taskLooksLikeOnlyTimingOrBudget)) patch.task = 'автоматизация процессов';

  patch.niche = firstMatch(text, [
    /(?:ниша|бизнес|сфера|занимаемся|мы)\s*[:-]?\s*([^\n.]+)/i,
  ]);

  if (!patch.niche) {
    if (/салон|клиник|ресторан|магазин|недвиж|строй|курс|школ|доставка/i.test(lower)) {
      patch.niche = firstMatch(text, [/([^.!\n]*(?:салон|клиник|ресторан|магазин|недвиж|строй|курс|школ|доставка)[^.!\n]*)/i]);
    }
  }

  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => typeof value === 'string' && value.trim()),
  ) as Partial<Brief>;
}

export function getMissingFields(brief: Partial<Brief>): string[] {
  const required: Array<keyof BriefDraft> = [
    'niche',
    'task',
    'websiteOrSocials',
    'problem',
    'desiredResult',
    'timeline',
    'budget',
    'decisionMaker',
  ];
  return required.filter((field) => !brief[field]?.trim());
}

export function getNextBriefQuestion(brief: Partial<Brief>): string {
  const missing = getMissingFields(brief);
  const next = missing[0] as keyof BriefDraft | undefined;
  const questions: Record<keyof BriefDraft, string> = {
    niche: 'Какая ниша и что за бизнес?',
    task: 'Что конкретно нужно сделать: сайт, CRM, бот, автоматизация или что-то другое?',
    websiteOrSocials: 'Есть сайт, соцсети или референсы, на которые можно посмотреть?',
    references: 'Есть примеры, которые нравятся по логике или визуалу?',
    problem: 'Какая главная проблема сейчас: мало заявок, ручная рутина, хаос в учёте, слабая упаковка?',
    desiredResult: 'Какой результат хочешь получить после первого этапа?',
    timeline: 'По срокам как ориентируемся?',
    budget: 'По бюджету есть комфортный коридор?',
    decisionMaker: 'Кто принимает финальное решение по проекту?',
  };
  return next ? questions[next] : 'Вводные в целом собраны. Двигаемся к первому платному шагу?';
}

/**
 * One-message mini-brief: ask for all the key missing fields at once (not one
 * question at a time). Keeps it to the highest-signal fields so it stays short.
 */
export function getMiniBriefQuestion(brief: Partial<Brief>): string {
  const priority: Array<keyof BriefDraft> = ['niche', 'task', 'websiteOrSocials', 'timeline', 'budget'];
  const missing = priority.filter((field) => !brief[field]?.trim());
  if (missing.length === 0) return 'Вводные в целом собраны. Двигаемся к первому шагу?';
  const labels = missing.map((field) => BRIEF_FIELD_LABELS[field]);
  return `Чтобы сразу дать точную структуру, накидай коротко: ${labels.join(', ')}.`;
}

export function generateBriefSummary(brief: Partial<Brief>): string {
  const lines: string[] = ['Коротко собрал вводные:'];
  for (const [field, label] of Object.entries(BRIEF_FIELD_LABELS) as Array<[keyof BriefDraft, string]>) {
    const value = brief[field];
    if (value) lines.push(`- ${label}: ${value}`);
  }
  return lines.join('\n');
}

export function mergeBrief(existing: Partial<Brief> | null | undefined, patch: Partial<Brief>): Partial<Brief> {
  return {
    ...(existing ?? {}),
    ...Object.fromEntries(
      Object.entries(patch).filter(([, value]) => typeof value === 'string' && value.trim()),
    ),
  };
}
