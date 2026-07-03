import type { ObjectionType } from './types';

/**
 * Objection detector (roadmap §3, §6). Cyrillic-safe regex → which objections
 * the message raises. Deterministic; the objection handler builds the reply.
 */

const OBJECTION_PATTERNS: Array<{ type: ObjectionType; re: RegExp }> = [
  { type: 'expensive', re: /дорого|дороговат|дешевле|нет\s+таких\s+денег|не\s+потяну|кусается|дороговато|бюджет\s+не\s+тянет|это\s+много/i },
  { type: 'thinking', re: /подума|посоветуюсь|надо\s+обдумать|пока\s+думаю|дай\s+подумать|надо\s+переварить|мне\s+нужно\s+время/i },
  { type: 'need_examples', re: /примеры\s+работ|покажите\s+кейс|есть\s+кейс|похожие\s+работ|докаж|а\s+вы\s+делали|результаты\s+покаж/i },
  { type: 'need_guarantee', re: /гаранти|а\s+если\s+не\s+получится|вернёте\s+деньги|а\s+вдруг\s+не\s+выйдет|где\s+гарантия/i },
  { type: 'compare_competitors', re: /у\s+других\s+дешевле|сравнива|смотрю\s+варианты|у\s+конкурент|другие\s+предлага|нашёл\s+дешевле|есть\s+предложение\s+дешевле/i },
  { type: 'not_ready', re: /не\s+сейчас|пока\s+не\s+готов|давайте\s+потом|ещё\s+рано|не\s+готов\s+пока|попозже|как-?нибудь\s+потом/i },
];

export function detectObjections(text: string): ObjectionType[] {
  const found = new Set<ObjectionType>();
  for (const { type, re } of OBJECTION_PATTERNS) {
    if (re.test(text)) found.add(type);
  }
  return [...found];
}
