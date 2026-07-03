import type { ParsedProjectBrief } from './briefTypes';

/**
 * Internal project dossier (spec §1.7). After a brief is parsed, we build a
 * markdown doc for the MANAGER (not the client) so менеджер instantly sees who the
 * client is, what to build, budget/timeline, risks, gaps and what to ask next.
 * Markdown is fine here — this never goes to the client. The doc must NOT promise
 * a final price: if data is thin it says so, and a preliminary range is only
 * shown when the catalog/pricing layer supplied one.
 */

export interface BriefDossierInput {
  recommendedService?: string | null;
  estimateRange?: string | null;
  humanReviewRequired?: boolean;
  clientDisplayName?: string | null;
}

function line(label: string, value?: string | string[] | null): string | null {
  if (!value || (Array.isArray(value) && value.length === 0)) return null;
  return `- **${label}:** ${Array.isArray(value) ? value.join(', ') : value}`;
}

function section(title: string, rows: Array<string | null>): string | null {
  const body = rows.filter(Boolean);
  if (body.length === 0) return null;
  return [`### ${title}`, ...body].join('\n');
}

export function buildBriefDossierMarkdown(
  brief: ParsedProjectBrief,
  input: BriefDossierInput = {},
): string {
  const meta = brief.meta;
  const confidencePct = Math.round((meta.confidence ?? 0) * 100);

  const header = [
    `# Проект по брифу${input.clientDisplayName ? ` — ${input.clientDisplayName}` : ''}`,
    `Полнота брифа: ${confidencePct}% · Срочность: ${meta.urgencyLevel}${
      meta.projectType ? ` · Тип: ${meta.projectType}` : ''
    }`,
    meta.confidence < 0.5
      ? '> Данных пока немного — это предварительное понимание, не финальная оценка.'
      : '> Предварительное понимание проекта. Финальная смета — после уточнений/аудита.',
  ].join('\n');

  const blocks: Array<string | null> = [
    section('Кто клиент', [
      line('Имя', brief.client.name),
      line('Роль', brief.client.role),
      line('Связь', brief.client.contactMethod),
      line('Кто решает', brief.client.decisionMakers),
    ]),
    section('Бизнес', [
      line('Компания', brief.company.name),
      line('Описание', brief.company.description),
      line('Регион', brief.company.region),
      line('Аудитория', brief.company.targetAudience),
      line('Боли клиентов', brief.company.customerPains),
    ]),
    section('Что нужно сделать', [
      line('Тип проекта', meta.projectType || brief.project.type),
      line('Цель', brief.project.goal),
      line('Критерии успеха', brief.project.successCriteria),
      line('Текущие проблемы', brief.project.currentProblems),
      line('Страницы / разделы', brief.project.pages),
      line('Главное действие', brief.project.mainAction),
      line('Формы', brief.project.forms),
    ]),
    section('Ключевой функционал', [
      line('Обязательно', brief.functionality.required),
      line('Админка', brief.functionality.adminPanel),
      line('Роли', brief.functionality.userRoles),
      line('Уведомления', brief.functionality.notifications),
      line('Оплаты', brief.functionality.payments),
      line('Интеграции', brief.functionality.integrations),
    ]),
    section('Контент', [
      line('Тексты', brief.content.hasTexts),
      line('Фото/видео', brief.content.hasPhotoVideo),
      line('Копирайтинг', brief.content.needCopywriting),
      line('Изображения', brief.content.needImages),
    ]),
    section('Дизайн', [
      line('Стиль', brief.design.preferredStyle),
      line('Нравится', brief.design.likedReferences),
      line('Не нравится', brief.design.dislikedReferences),
      line('Фирменный стиль', brief.design.brandStyle),
      line('Анимации', brief.design.animations),
    ]),
    section('Сроки и бюджет', [
      line('Запуск', brief.timelineBudget.launchDate),
      line('Важные даты', brief.timelineBudget.importantDates),
      line('Бюджет', brief.timelineBudget.budget),
      line('Приоритет', brief.timelineBudget.priority),
    ]),
    section('Риски', meta.riskFlags.map((r) => `- ${r}`)),
    section(
      'Чего не хватает',
      [
        ...meta.missingCriticalFields.map((m) => `- ${m}`),
        meta.emptySections.length ? line('Пустые разделы', meta.emptySections) : null,
      ],
    ),
    section('Какие вопросы задать', meta.nextBestQuestions.map((q) => `- ${q}`)),
    section('Оценка', [
      input.recommendedService ? line('Рекомендуемая услуга', input.recommendedService) : null,
      input.estimateRange ? line('Предварительная вилка', input.estimateRange) : null,
      input.estimateRange ? '- _Не финальная цена. Требует подтверждения после уточнений._' : null,
      input.humanReviewRequired ? '- Требуется ручная проверка сметы менеджером перед отправкой клиенту.' : null,
    ]),
  ];

  const summary = meta.summaryForManager
    ? section('Коротко', [meta.summaryForManager])
    : null;

  return [header, summary, ...blocks].filter(Boolean).join('\n\n').trim();
}
