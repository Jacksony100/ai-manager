/**
 * Reply Critic quality rules (roadmap §4). Deterministic, Cyrillic-safe checks
 * on a generated reply's SALES quality (the safety checks live in replyValidator
 * and are folded in by replyCritic). Each returns true when the issue is present.
 */

import { countAiTells } from '../humanizer/humanizeText';

const CTA = /\?|аудит|бриф|смет|след[а-яё]*\s+шаг|давай(?:те)?|предлага|могу\s+(?:предложить|подготовить|собрать|накидать)|уточни|подскажи|начн[её]м|созвон|стартан|зафиксир/i;

export function detectTooLong(text: string): boolean {
  const sentences = (text.match(/[.!?…]/g) ?? []).length;
  return text.length > 700 || sentences > 6;
}

export function detectTooRobotic(text: string): boolean {
  if (/\*\*|(?:^|\s)\*(?:\s|\w)|^#{1,6}\s|[—–]{1}/m.test(text)) return true; // markdown / long dash
  if (/(?:здравствуйте[!,.]?\s+я\s+(?:виртуальн|ваш\s+ассистент))|чем\s+могу\s+(?:вам\s+)?помочь|рад\s+помочь\s+вам|ваш\s+запрос\s+(?:принят|важен)|обрабат[а-яё]*\s+ваш\s+запрос/i.test(text)) {
    return true;
  }
  // Canned AI "tells" (sycophancy, dead closers, corporate filler): THREE or more
  // distinct tells reads like a bot even without markdown/emoji. The threshold is
  // 3 (not 2) so ordinary sales copy that happens to pair one mild pleasantry with
  // one cliché — e.g. «широкий спектр кейсов … надеюсь, будут полезны» — is not
  // flagged as a false positive.
  if (countAiTells(text) >= 3) return true;
  const emoji = text.match(/\p{Extended_Pictographic}/gu) ?? [];
  return emoji.length > 2;
}

export function detectNoNextStep(text: string): boolean {
  return !CTA.test(text);
}

const REPEAT_FIELD_PATTERNS: Record<string, RegExp> = {
  budget: /какой\s+(?:у\s+вас\s+)?бюджет|на\s+какой\s+бюджет|скольк[оа]\s+готов[а-яё]*\s+(?:потрат|вложи)|есть\s+ли\s+бюджет|бюджетн[а-яё]*\s+ориентир/i,
  deadline: /какие\s+срок|к\s+какому\s+сроку|когда\s+(?:нужно|надо|хотите)\s+запуст|есть\s+ли\s+срок|по\s+срокам\s+как/i,
  niche: /какая\s+(?:у\s+вас\s+)?ниша|чем\s+(?:вы\s+)?занима|что\s+(?:вы\s+)?продаёте/i,
  task: /что\s+(?:именно\s+)?(?:нужно|хотите)\s+(?:сделать|разработать|получить)|какая\s+(?:у\s+вас\s+)?задача/i,
};

export function detectRepeatedQuestions(text: string, doNotRepeat: string[]): string[] {
  return doNotRepeat.filter((field) => REPEAT_FIELD_PATTERNS[field]?.test(text));
}

const PUSHES_PAYMENT = /давай(?:те)?\s+ссылк|ссылк[а-яё]*\s+на\s+оплат|переход[а-яё]*\s+к\s+оплат|выставлю\s+сч[её]т|скинь[а-яё]*\s+реквизит|готов[а-яё]*\s+прин[а-яё]*\s+оплат|можете\s+оплатить/i;

export function detectWrongStagePayment(text: string, readiness?: string): boolean {
  if (readiness !== 'researching' && readiness !== 'comparing') return false;
  return PUSHES_PAYMENT.test(text);
}
