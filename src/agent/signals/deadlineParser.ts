import type { DeadlineSignal } from './types';

/**
 * Deadline / urgency parser (roadmap §3). Cyrillic-safe. Returns undefined when
 * the message says nothing about timing. NB: bare «завтра/сегодня» is only a
 * WEAK signal — combined with a launch/urgency cue it becomes high urgency.
 */

const HIGH = /срочно|горит|ваще\s+срочно|как\s+можно\s+быстрее|asap|вчера\s+надо|очень\s+нужно\s+быстро|уже\s+вчера|на\s+вчера/i;
const HARD_DATE_SOON = /(?:сегодня|завтра|послезавтра|к\s+завтра|в\s+ближайшие\s+дни|на\s+этой\s+неделе)/i;
const LAUNCH_CUE = /запуск|стартуем|надо\s+успеть|дедлайн|сдать|релиз|открыти|мероприят|акци|распродаж/i;
const MEDIUM = /на\s+днях|через\s+недел|через\s+пару\s+недел|за\s+недел[юяе]|за\s+пару\s+недел|к\s+(?:пятниц|понедельник|концу\s+недели|концу\s+месяца)|в\s+этом\s+месяце|в\s+течени/i;
const LOW = /не\s+горит|не\s+срочно|когда-?нибудь|в\s+перспектив|через\s+пару\s+месяц|во\s+втором\s+квартал|время\s+есть|не\s+к\s+спеху|спокойно/i;

export function parseDeadline(text: string): DeadlineSignal | undefined {
  const lower = text.toLowerCase();

  if (LOW.test(lower)) {
    return { raw: (lower.match(LOW)?.[0] ?? '').trim(), urgency: 'low', confidence: 0.7 };
  }
  if (HIGH.test(lower)) {
    return { raw: (lower.match(HIGH)?.[0] ?? '').trim(), urgency: 'high', confidence: 0.85 };
  }
  if (HARD_DATE_SOON.test(lower)) {
    const urgency = LAUNCH_CUE.test(lower) ? 'high' : 'medium';
    return { raw: (lower.match(HARD_DATE_SOON)?.[0] ?? '').trim(), urgency, confidence: urgency === 'high' ? 0.8 : 0.55 };
  }
  if (MEDIUM.test(lower)) {
    return { raw: (lower.match(MEDIUM)?.[0] ?? '').trim(), urgency: 'medium', confidence: 0.6 };
  }
  return undefined;
}
