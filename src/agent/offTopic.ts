import { env, isOpenAIConfigured, llmModel } from '../config/env';
import { logger } from '../utils/logger';
import { llmChat } from './llm';
import { OFF_TOPIC_RESPONSE } from './classifier';
import { getAiSettings } from '../settings/settingsService';
import { getTemplateBody } from '../settings/templates';

/**
 * Off-topic handling (spec §2, §8): the bot must NEVER hard-refuse or fall
 * silent. It briefly answers like a human and mildly bridges back to services /
 * audit / estimate. The depth is controlled by AiManagerSettings.offTopicMode:
 *   - bridge_only            → just the bridge template, no answer;
 *   - short_answer_and_bridge→ one-sentence answer + bridge;
 *   - answer_and_bridge      → a slightly fuller answer + bridge.
 * Sensitive topics (medical/legal/financial) get a soft disclaimer.
 */

const SENSITIVE_PATTERN =
  /диагноз|лечени|таблетк|болезн|симптом|врач|юрист|суд|иск|нотариус|налог|инвестиц|кредит|акци[ияй]|трейд/i;

// Politics / hot-button topics: never give an opinion or a real answer — deflect.
const POLITICS =
  /политик|выбор[аовы]|президент|путин|зеленск|санкци|\bвойн|митинг|оппозиц|депутат|госдум|навальн/i;

const BRIDGE_TAIL =
  'Если вернуться к вашей задаче, подскажите, пожалуйста, какая у вас ниша и что хотите улучшить в первую очередь?';

/**
 * Light deflection when there's nothing sensible to answer (or the topic is
 * politics/provocative). Never dry, never silent (owner's rule). In first-person
 * (owner) mode it may lean into the persona ("не бот"); in assistant mode it
 * stays neutral (honesty boundary — never claims to be human).
 */
export function personaDeflection(text: string): string {
  const politics = POLITICS.test(text);
  const ownerMode = env.BOT_IDENTITY_MODE === 'owner';
  if (politics) {
    return ownerMode
      ? 'Про политику я вам не советчик, я больше по проектам, чем по выборам.'
      : 'Политику не комментирую. Я тут по проектам: сайты, CRM, боты, автоматизация.';
  }
  return ownerMode
    ? 'Хах, если приняли меня за бота, то зря. Я тут по делу, а не по угадайкам.'
    : 'Хах, это не совсем ко мне. Я тут по проектам и задачам, а не по случайным темам.';
}

/**
 * Deterministic humorous off-topic reactions in менеджер's voice (spec §1.10). Used
 * when there is no LLM to write a live answer: a short, friendly line that gently
 * turns the conversation back to the project. Keeps «вы», no long dash, no bold.
 * Returns null when the message doesn't match a known off-topic pattern (the
 * caller then falls back to the plain bridge).
 */
const HUMOR_PATTERNS: Array<{ re: RegExp; reply: string }> = [
  {
    re: /(?:вы|ты)\s+(?:вообще\s+)?(?:человек|бот|робот|живой|живая|настоящ)/i,
    reply: 'Почти. Но брифы читаю быстрее человека 🙂 Давайте по проекту продолжим, чтобы нормально собрать смету.',
  },
  {
    re: /анекдот|пошути|шутк|рассмеши|прикол/i,
    reply: 'Могу, но боюсь после анекдота сайт сам себя не соберёт 🙂 Давайте лучше добьём пару вопросов по задаче.',
  },
  {
    re: /(?:ты|вы)\s+сп(?:ишь|ите)|не\s+сп(?:ишь|ите)|когда\s+спите/i,
    reply: 'Я нет, но менеджеру иногда надо 🙂 По проекту я на связи, могу подсказать следующий шаг.',
  },
  {
    re: /без\s+брифа|го\s+без|давай\s+без\s+брифа|можно\s+без\s+брифа/i,
    reply:
      'Можно и без брифа, но тогда есть риск промахнуться по цене и срокам. Давайте хотя бы 3 вещи: что делаем, какие функции нужны и когда запуск.',
  },
  {
    re: /дорого|дороговат|мало\s+денег|нет\s+таких\s+денег/i,
    reply:
      'Понимаю. Можно не раздувать проект и собрать MVP. Главное сейчас понять, что критично для запуска, а что можно оставить на второй этап.',
  },
  {
    re: /как\s+(?:дела|настроени)|как\s+ты|как\s+вы\s+там/i,
    reply: 'Всё рабочее, спасибо 🙂 Давайте вернёмся к задаче, чтобы я нормально собрал смету.',
  },
  {
    // "почему так долго?" — the humanizer sometimes pauses; own it lightly.
    re: /почему\s+(?:так\s+)?долго|чего\s+так\s+долго|ч[её]\s+так\s+долго|долго\s+отвеча/i,
    reply: 'Иногда беру паузу, чтобы ответить по делу, а не отпиской 🙂 Давайте вернёмся к задаче, подскажу следующий шаг.',
  },
  {
    // "а можно быстрее?"
    re: /можно\s+(?:по)?быстрее|давай\s+быстрее|нельзя\s+(?:ли\s+)?быстрее|побыстрее/i,
    reply: 'Могу и быстрее, тут вопрос не в скорости, а в том, чтобы попасть в задачу. Давайте по сути: что нужно сделать и к какому сроку?',
  },
  {
    // "что умеешь?"
    re: /что\s+(?:ты\s+)?умеешь|что\s+(?:ты\s+)?можешь|что\s+вы\s+умеете|чем\s+(?:можешь\s+)?помож|какие\s+услуги/i,
    reply: 'По делу умею много: сайты и лендинги, CRM, боты, автоматизация, интеграции. Скажите, что за задача, и подскажу, с чего начать.',
  },
  {
    // "скинь цену сразу"
    re: /(?:скинь|назови|давай|дай)\s+цену\s+сразу|сразу\s+цену|цену\s+сразу|просто\s+цену|прайс\s+скинь/i,
    reply: 'Цену наугад назвать значит промахнуться. Давайте 3 вещи: что делаем, какие функции нужны и когда запуск, и я дам вилку.',
  },
];

export function offTopicHumorFallback(text: string): string | null {
  for (const { re, reply } of HUMOR_PATTERNS) {
    if (re.test(text)) return reply;
  }
  return null;
}

export interface OffTopicDeps {
  chat?: (system: string, user: string) => Promise<string>;
}

async function shortAnswer(text: string, fuller: boolean, deps: OffTopicDeps): Promise<string | null> {
  const chat = deps.chat;
  const useLlm = chat || isOpenAIConfigured();
  if (!useLlm) return null;
  const system =
    'Ты вежливый деловой ассистент студии разработки. Клиент задал вопрос не по твоим услугам. ' +
    `Ответь по-человечески и по существу ${fuller ? 'в 1-2 коротких предложениях' : 'одним коротким предложением'}, ` +
    'без markdown, без символов * и #, без длинного тире. Не добавляй призывов и вопросов в конце — их добавят отдельно. ' +
    'Если тема медицинская/юридическая/финансовая — дай мягкий дисклеймер и посоветуй профильного специалиста.';
  try {
    const runner = chat ?? ((sys: string, usr: string) =>
      llmChat({
        model: llmModel(),
        temperature: 0.5,
        max_tokens: 160,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: usr },
        ],
      }));
    const answer = (await runner(system, text)).trim();
    return answer || null;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'off-topic short answer failed');
    return null;
  }
}

/**
 * Build the full off-topic reply (answer + bridge) per settings. Returns a plain
 * string ready to send as a fixed message (so it bypasses the reply validator's
 * off-topic redirect, which would otherwise strip the answer).
 */
export async function buildOffTopicReply(text: string, deps: OffTopicDeps = {}): Promise<string> {
  const settings = await getAiSettings().catch(() => null);
  const mode = settings?.offTopicMode ?? 'short_answer_and_bridge';
  const bridge = await getTemplateBody('off_topic_bridge').catch(() => OFF_TOPIC_RESPONSE);

  if (mode === 'bridge_only') return bridge || OFF_TOPIC_RESPONSE;

  // Politics / provocative-sensitive: never answer on the merits, deflect + bridge.
  if (POLITICS.test(text)) {
    return `${personaDeflection(text)}\n\n${BRIDGE_TAIL}`.trim();
  }

  const answer = await shortAnswer(text, mode === 'answer_and_bridge', deps);
  if (!answer) {
    // No live LLM answer: a short joke when the message matches a known off-topic
    // pattern (spec §1.10), otherwise a light persona deflection. NEVER a dry
    // bridge or silence — the bot must not look dead/robotic (owner's rule).
    const humor = offTopicHumorFallback(text) ?? personaDeflection(text);
    return `${humor}\n\n${BRIDGE_TAIL}`.trim();
  }

  const disclaimer = SENSITIVE_PATTERN.test(text)
    ? ' Это не совет специалиста — по таким вопросам лучше обратиться к профильному эксперту.'
    : '';
  // The answer is a real reply; append the bridge so we always return to work.
  return `${answer}${disclaimer}\n\n${BRIDGE_TAIL}`.trim();
}
