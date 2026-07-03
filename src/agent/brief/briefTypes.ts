import { z } from 'zod';

/**
 * Structured project brief (spec §1.6). The DOCX a client fills in is parsed to
 * this shape. Everything is optional except `meta` — the parser must NOT invent
 * answers that aren't in the file, it leaves them undefined and records the gap
 * in `meta.emptySections` / `meta.missingCriticalFields`.
 *
 * The Zod schema below is the single validator: the deterministic parser and the
 * LLM parser both produce values validated against it, so a malformed LLM JSON
 * can never reach the rest of the system.
 */

const str = z.string().trim().min(1).max(2000).optional();
const strList = z.array(z.string().trim().min(1).max(500)).max(60).optional();

export const UrgencyLevelSchema = z.enum(['none', 'warning', 'urgent', 'critical']);
export type UrgencyLevel = z.infer<typeof UrgencyLevelSchema>;

export const ParsedProjectBriefSchema = z.object({
  client: z
    .object({
      name: str,
      role: str,
      contactMethod: str,
      decisionMakers: str,
    })
    .default({}),
  company: z
    .object({
      name: str,
      description: str,
      region: str,
      targetAudience: str,
      customerPains: str,
    })
    .default({}),
  project: z
    .object({
      type: str,
      goal: str,
      successCriteria: str,
      currentProblems: str,
      pages: strList,
      mainBlocks: strList,
      mainAction: str,
      forms: strList,
    })
    .default({}),
  functionality: z
    .object({
      required: strList,
      adminPanel: strList,
      userRoles: strList,
      notifications: strList,
      payments: strList,
      integrations: strList,
    })
    .default({}),
  content: z
    .object({
      hasTexts: str,
      hasPhotoVideo: str,
      needCopywriting: str,
      needImages: str,
    })
    .default({}),
  design: z
    .object({
      preferredStyle: str,
      likedReferences: strList,
      dislikedReferences: strList,
      brandStyle: str,
      animations: str,
    })
    .default({}),
  market: z
    .object({
      competitors: strList,
      competitorLikes: str,
      competitorDislikes: str,
      differences: str,
    })
    .default({}),
  technical: z
    .object({
      domain: str,
      hosting: str,
      corporateEmail: str,
      analytics: str,
      seo: str,
    })
    .default({}),
  legal: z
    .object({
      documents: strList,
      requisites: str,
    })
    .default({}),
  timelineBudget: z
    .object({
      launchDate: str,
      importantDates: str,
      budget: str,
      priority: str,
    })
    .default({}),
  process: z
    .object({
      approvalFormat: str,
      communicationFrequency: str,
      materialsOwner: str,
      expectedResult: str,
    })
    .default({}),
  extra: z
    .object({
      mustHave: str,
      mustNotHave: str,
      examples: strList,
      otherImportantInfo: str,
      shortSummary: str,
    })
    .default({}),
  meta: z.object({
    confidence: z.number().min(0).max(1).default(0),
    emptySections: z.array(z.string()).default([]),
    missingCriticalFields: z.array(z.string()).default([]),
    riskFlags: z.array(z.string()).default([]),
    budgetSignals: z.array(z.string()).default([]),
    deadlineSignals: z.array(z.string()).default([]),
    projectType: z.string().optional(),
    urgencyLevel: UrgencyLevelSchema.default('none'),
    nextBestQuestions: z.array(z.string()).default([]),
    summaryForManager: z.string().default(''),
    replyToClient: z.string().default(''),
    recommendedNextStep: z.string().default(''),
  }),
});

export type ParsedProjectBrief = z.infer<typeof ParsedProjectBriefSchema>;

/**
 * The 16 canonical brief sections, in order (spec §1.5). `key` is the leading
 * number the DOCX questions are numbered under (`3.1`, `3.2`…), used by the
 * deterministic parser to attribute answers to a section.
 */
export interface BriefSection {
  key: number;
  title: string;
}

export const BRIEF_SECTIONS: BriefSection[] = [
  { key: 1, title: 'Контактная информация' },
  { key: 2, title: 'О компании или проекте' },
  { key: 3, title: 'Цель проекта' },
  { key: 4, title: 'Текущий сайт или материалы' },
  { key: 5, title: 'Дизайн и визуальный стиль' },
  { key: 6, title: 'Структура проекта' },
  { key: 7, title: 'Функционал' },
  { key: 8, title: 'Контент' },
  { key: 9, title: 'Конкуренты и рынок' },
  { key: 10, title: 'Техническая часть' },
  { key: 11, title: 'Юридические документы' },
  { key: 12, title: 'Сроки и бюджет' },
  { key: 13, title: 'Процесс работы' },
  { key: 14, title: 'Дополнительные пожелания' },
  { key: 15, title: 'Материалы, которые желательно приложить' },
  { key: 16, title: 'Итоговый короткий вопрос' },
];

export const BRIEF_SECTION_TITLE_BY_KEY: Record<number, string> = Object.fromEntries(
  BRIEF_SECTIONS.map((s) => [s.key, s.title]),
);

/** An all-empty brief with a valid (low-confidence) meta block. */
export function emptyParsedBrief(): ParsedProjectBrief {
  return ParsedProjectBriefSchema.parse({
    meta: {
      confidence: 0,
      emptySections: BRIEF_SECTIONS.map((s) => s.title),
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
}
