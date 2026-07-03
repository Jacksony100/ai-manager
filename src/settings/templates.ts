import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

/**
 * Editable message templates (spec §7, §11). Ships with a full set of Russian
 * business-tone defaults; the admin panel can override any of them (stored in
 * MessageTemplate). Placeholders `{var}` are substituted at send time.
 *
 * Supported variables: {client_name} {niche} {service_title} {estimate_lines}
 * {total_range} {payment_link} {payment_details} {manager_name} {portfolio_url}
 * {case_lines}
 */

export interface TemplateDef {
  key: string;
  title: string;
  body: string;
}

export const DEFAULT_TEMPLATES: TemplateDef[] = [
  {
    key: 'greeting',
    title: 'Приветствие',
    body: 'Добрый день! Подскажите, пожалуйста, какая у вас задача: сайт, CRM, AI-виджет, бот, интеграция — или пока хотите начать с бесплатного аудита?',
  },
  {
    key: 'niche_question',
    title: 'Вопрос про нишу',
    body: 'Чтобы предложить не абстрактное решение, а нормальную смету, уточните, пожалуйста: какая у вас ниша, что продаёте и где сейчас принимаете заявки?',
  },
  {
    key: 'free_audit',
    title: 'Бесплатный аудит',
    body: 'Можем начать с бесплатного аудита: я посмотрю текущую ситуацию, задам несколько вопросов и предложу понятный план — что делать сначала, сколько это может стоить и где можно сэкономить.',
  },
  {
    key: 'task_clarify',
    title: 'Уточнение задачи',
    body: 'Расскажите, пожалуйста, чуть подробнее про задачу: что уже есть (сайт, CRM, соцсети) и какой результат хотите получить в первую очередь — больше заявок, автоматизация, продажи или что-то ещё?',
  },
  {
    key: 'budget_clarify',
    title: 'Уточнение бюджета',
    body: 'Есть ли у вас ориентир по бюджету на этот этап? Даже примерный коридор поможет предложить оптимальный вариант.',
  },
  {
    key: 'timeline_clarify',
    title: 'Уточнение сроков',
    body: 'По срокам как ориентируемся — есть ли дата, к которой хотелось бы запустить?',
  },
  {
    key: 'service_recommendation',
    title: 'Подбор услуги',
    body: 'По вашему описанию хорошо подойдёт «{service_title}». Расскажу коротко, что входит, и мы сможем прикинуть смету.',
  },
  {
    key: 'estimate',
    title: 'Предварительная смета',
    body: 'По вашему описанию предварительно вижу такой состав:\n{estimate_lines}\nОриентир по бюджету: {total_range}. Точную сумму лучше зафиксировать после короткого аудита или брифа.',
  },
  {
    key: 'payment_question',
    title: 'Вопрос про оплату',
    body: 'Оплачиваем тогда? Как вам удобнее — ссылкой ЮKassa или переводом по СБП/реквизитам?',
  },
  {
    key: 'payment_method_select',
    title: 'Выбор способа оплаты',
    body: 'Хорошо. Подскажите, как удобнее оплатить: {payment_methods} — и я всё подготовлю.',
  },
  {
    key: 'payment_yookassa_link',
    title: 'Отправка ЮKassa-ссылки',
    body: 'Готово. Вот ссылка на оплату «{service_title}»: {payment_link}\nПосле оплаты я всё увижу и мы продолжим по следующему шагу.',
  },
  {
    key: 'payment_transfer',
    title: 'Инструкция по переводу/СБП',
    body: 'Хорошо, можно переводом. Реквизиты:\n{payment_details}\nПосле оплаты пришлите, пожалуйста, чек сюда — я сверю сумму, дату и получателя и передам оплату на подтверждение.',
  },
  {
    key: 'receipt_request',
    title: 'Просьба прислать чек',
    body: 'После перевода пришлите, пожалуйста, чек сюда (картинкой или PDF). Я проверю сумму, дату и получателя и передам оплату на подтверждение.',
  },
  {
    key: 'receipt_received',
    title: 'Чек получен, анализирую',
    body: 'Спасибо, чек получил. Проверяю сумму, дату и получателя — это займёт минуту.',
  },
  {
    key: 'receipt_approved',
    title: 'Чек принят',
    body: 'Всё сошлось: сумма и получатель совпадают. Оплату подтвердил, переходим к следующему шагу.',
  },
  {
    key: 'receipt_needs_review',
    title: 'Чек требует проверки',
    body: 'В чеке вижу данные, которые нужно сверить вручную. Я передал оплату на проверку, чтобы всё было корректно — вернусь с подтверждением.',
  },
  {
    key: 'brief_send',
    title: 'Отправка брифа клиенту',
    body:
      'Здравствуйте. Чтобы нормально понять задачу и не дёргать вас по 10 раз, отправляю короткий бриф. ' +
      'Можно заполнить не идеально, главное по сути. Как заполните, пришлите файл сюда, я прочитаю и соберу понимание по проекту.',
  },
  {
    key: 'brief_suggest',
    title: 'Предложить заполнить бриф',
    body:
      'Чтобы сразу собрать точную смету и не гонять вас по мелочам, удобнее всего пройти короткий бриф. ' +
      'Если ок, я пришлю файл, вы заполните по сути и отправите обратно, а я соберу понимание по проекту.',
  },
  {
    key: 'brief_received',
    title: 'Бриф получен, читаю',
    body: 'Принял бриф, сейчас посмотрю что по задаче. Если где-то информации не хватит, задам пару точечных вопросов.',
  },
  {
    key: 'brief_empty',
    title: 'Бриф почти пустой',
    body:
      'Файл получил, но там почти нет ответов. Давайте так: можно заполнить хотя бы цель проекта, ' +
      'что нужно разработать, функционал, сроки и бюджет. Этого хватит, чтобы я нормально сориентировал вас.',
  },
  {
    key: 'brief_unsupported',
    title: 'Формат файла не подошёл',
    body:
      'Файл получил, но не смог его открыть. Пришлите, пожалуйста, бриф в формате DOCX или ответьте текстом по пунктам, я всё соберу.',
  },
  {
    key: 'off_topic_bridge',
    title: 'Оффтоп: коротко ответить и вернуть к делу',
    body: 'Могу коротко ответить, но я здесь в первую очередь помогаю с услугами, аудитом, сметой и запуском проекта. Если вернуться к вашей задаче: подскажите, пожалуйста, какая у вас ниша и что хотите улучшить в первую очередь?',
  },
  {
    key: 'no_budget',
    title: 'Нет бюджета',
    body: 'Понимаю. Тогда предлагаю начать с бесплатного аудита — разберём ситуацию и составим план, а к бюджету вернёмся, когда будет понятен объём. Так вы ничем не рискуете.',
  },
  {
    key: 'client_hesitates',
    title: 'Клиент сомневается',
    body: 'Это нормально — давайте без спешки. Могу коротко показать, как это будет выглядеть на вашем примере, и мы решим, стоит ли двигаться дальше. Что вызывает больше всего сомнений?',
  },
  {
    key: 'handoff',
    title: 'Передача менеджеру',
    body: 'Тут лучше, чтобы подключился {manager_name} и ответил по деталям лично. Я передал ваши вводные — с вами свяжутся.',
  },
  {
    key: 'follow_up',
    title: 'Финальный follow-up',
    body: 'Напомню о себе по вашему проекту. Если удобно продолжить — подскажите, и мы двинемся к следующему шагу: аудит, смета или запуск.',
  },
  {
    key: 'portfolio_link',
    title: 'Портфолио: ссылка',
    body: 'Конечно. Портфолио можно посмотреть здесь: {portfolio_url}. Если хотите, подберу 2–3 похожих кейса под вашу нишу.',
  },
  {
    key: 'portfolio_summary',
    title: 'Портфолио: ссылка + позиционирование',
    body: 'Да, конечно. менеджер делает сайты, CRM/кабинеты, AI-сервисы, mini apps и автоматизацию под бизнес. Портфолио: {portfolio_url}',
  },
  {
    key: 'portfolio_cases',
    title: 'Портфолио: релевантные кейсы',
    body: 'Да, конечно. Портфолио: {portfolio_url}\n\nИз похожего могу выделить:\n{case_lines}\n\nЧтобы точнее подобрать пример, подскажите, пожалуйста, какая у вас ниша и что хотите собрать?',
  },
  {
    key: 'portfolio_after_cta',
    title: 'Портфолио: CTA после кейсов',
    body: 'Могу дальше предложить формат под вашу задачу и примерную смету. Какая у вас ниша и что нужно запустить?',
  },
  {
    key: 'urgent_client_handoff',
    title: 'Срочно: передал менеджеру',
    body: 'Передал менеджеру — здесь лучше подключиться лично. Он посмотрит детали и ответит по существу.',
  },
  {
    key: 'urgent_payment_handoff',
    title: 'Срочно: вопрос по оплате менеджеру',
    body: 'Вижу, что вопрос по оплате важный. Передал менеджеру на ручную проверку, чтобы не ошибиться с подтверждением.',
  },
  // --- Humanizer follow-up after silence (spec §20.2). Sent hours later when a
  // lead goes quiet mid-funnel; cancelled by any new client message.
  {
    key: 'follow_up_qualification',
    title: 'Follow-up: квалификация',
    body: 'Не дёргаю, просто чтобы не потерять диалог. По проекту лучше всего начать с пары вводных: ниша, задача, сроки и бюджетный ориентир.',
  },
  {
    key: 'follow_up_brief',
    title: 'Follow-up: бриф/вводные',
    body: 'Я на связи. По брифу и вводным логичный следующий шаг - зафиксировать объём и собрать понятную смету.',
  },
  {
    key: 'follow_up_offer',
    title: 'Follow-up: смета/оффер',
    body: 'Вернусь к проекту: по составу работ всё ещё вижу этот вариант как самый логичный старт. Если ок, можем зафиксировать первый шаг.',
  },
  {
    key: 'follow_up_payment',
    title: 'Follow-up: оплата',
    body: 'Напомню по оплате: как будет удобно - ссылка, перевод или СБП? После оплаты можно двигаться дальше по задаче.',
  },
];

const DEFAULTS_BY_KEY: Record<string, TemplateDef> = Object.fromEntries(
  DEFAULT_TEMPLATES.map((t) => [t.key, t]),
);

export type TemplateVars = Partial<{
  client_name: string;
  niche: string;
  service_title: string;
  estimate_lines: string;
  total_range: string;
  payment_link: string;
  payment_details: string;
  payment_methods: string;
  manager_name: string;
  portfolio_url: string;
  case_lines: string;
}>;

/** Substitute `{var}` placeholders; unknown/empty vars collapse to ''. */
export function renderTemplate(body: string, vars: TemplateVars = {}): string {
  return body
    .replace(/\{(\w+)\}/g, (_match, name: string) => {
      const value = (vars as Record<string, string | undefined>)[name];
      return value ?? '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface EffectiveTemplate extends TemplateDef {
  isActive: boolean;
  isOverridden: boolean;
  sortOrder: number;
}

/** Effective template list: DB overrides layered over the shipped defaults. */
export async function getTemplates(): Promise<EffectiveTemplate[]> {
  let overrides: Array<{ key: string; title: string; body: string; isActive: boolean; sortOrder: number }> = [];
  try {
    overrides = await prisma.messageTemplate.findMany();
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'templates read failed');
  }
  const byKey = new Map(overrides.map((o) => [o.key, o]));
  return DEFAULT_TEMPLATES.map((def, index) => {
    const override = byKey.get(def.key);
    return {
      key: def.key,
      title: override?.title ?? def.title,
      body: override?.body ?? def.body,
      isActive: override?.isActive ?? true,
      isOverridden: Boolean(override),
      sortOrder: override?.sortOrder ?? index,
    };
  });
}

/** Effective body for one template key (DB override or shipped default). */
export async function getTemplateBody(key: string, vars: TemplateVars = {}): Promise<string> {
  const def = DEFAULTS_BY_KEY[key];
  try {
    const override = await prisma.messageTemplate.findUnique({ where: { key } });
    if (override && override.isActive) return renderTemplate(override.body, vars);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error, key }, 'template read failed');
  }
  return def ? renderTemplate(def.body, vars) : '';
}

export async function saveTemplate(
  key: string,
  patch: { title?: string; body?: string; isActive?: boolean; sortOrder?: number },
): Promise<EffectiveTemplate> {
  const def = DEFAULTS_BY_KEY[key];
  const title = patch.title ?? def?.title ?? key;
  const body = patch.body ?? def?.body ?? '';
  const saved = await prisma.messageTemplate.upsert({
    where: { key },
    create: {
      key,
      title,
      body,
      isActive: patch.isActive ?? true,
      sortOrder: patch.sortOrder ?? DEFAULT_TEMPLATES.findIndex((t) => t.key === key),
    },
    update: {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
    },
  });
  return {
    key: saved.key,
    title: saved.title,
    body: saved.body,
    isActive: saved.isActive,
    isOverridden: true,
    sortOrder: saved.sortOrder,
  };
}
