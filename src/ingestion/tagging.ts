export const EXAMPLE_TAGS = [
  'lead_intro',
  'price_question',
  'brief_question',
  'objection_expensive',
  'deadline',
  'payment',
  'project_scope',
  'website',
  'crm',
  'ai_bot',
  'automation',
  'smm',
  'support',
  'conflict',
  'handoff',
] as const;

export type ExampleTag = (typeof EXAMPLE_TAGS)[number];

const TAG_PATTERNS: Record<ExampleTag, RegExp> = {
  lead_intro: /здравствуй|привет|добрый день|интересует|хочу заказать|нужен|подскажите|можете ли|вы делаете/i,
  price_question: /сколько стоит|стоимост|цена|прайс|по деньгам|сколько будет|во сколько/i,
  brief_question: /бриф|т\.?з\.?|техническое задание|какие задачи|что нужно|расскажите подробнее|уточн/i,
  objection_expensive: /дорого|дешевле|подешевле|скидк|нет такого бюджета|это много|не потянем/i,
  deadline: /срок|дедлайн|когда будет готов|как быстро|успе[её]те|к какому числу|по времени/i,
  payment: /оплат|сч[её]т|инвойс|реквизит|предоплат|перевед|ссылк[ауи]\s*(?:на\s*)?оплат/i,
  project_scope: /объ[её]м|этап|что входит|функционал|структур|план работ|скоуп/i,
  website: /сайт|лендинг|landing|веб|web|интернет-магазин/i,
  crm: /\bcrm\b|срм|amocrm|амосрм|битрикс|bitrix|учёт заявок|воронк/i,
  ai_bot: /(?<![а-яёa-z])бот[а-яё]*|чат-?бот|telegram bot|ai-?бот|нейросет|gpt|ассистент/i,
  automation: /автоматизаци|интеграц|\bapi\b|n8n|make|zapier|связать сервис|вебхук|webhook/i,
  smm: /маркетинг|\bsmm\b|реклам|таргет|контент|продвижен|трафик/i,
  support: /не работает|ошибк|помогите|поддержк|сломал|\bбаг\b|не грузит/i,
  conflict: /верните деньги|претензи|жалоб|обман|развод|недоволен|(?<![а-яёa-z])суд[а-яё]*/i,
  handoff: /менеджер|лично|созвон|позвони|менеджер|с человеком|голосом/i,
};

export function detectTags(userMessage: string, ownerReply: string): ExampleTag[] {
  const haystack = `${userMessage}\n${ownerReply}`;
  return EXAMPLE_TAGS.filter((tag) => TAG_PATTERNS[tag].test(haystack));
}

export function inferIntent(tags: ExampleTag[]): string {
  if (tags.includes('payment')) return 'payment_ready';
  if (tags.includes('conflict') || tags.includes('handoff')) return 'human_needed';
  if (tags.includes('price_question') || tags.includes('objection_expensive')) return 'price_question';
  if (tags.includes('brief_question')) return 'brief_answer';
  if (tags.includes('support')) return 'existing_client';
  return 'business_lead';
}

export function inferDealStage(tags: ExampleTag[]): string {
  if (tags.includes('payment')) return 'payment';
  if (tags.includes('objection_expensive')) return 'objection';
  if (tags.includes('brief_question')) return 'brief';
  if (tags.includes('price_question')) return 'pricing';
  if (tags.includes('lead_intro')) return 'intro';
  return 'qualifying';
}
