/**
 * Text-level Humanizer — the "как он ПИШЕТ" layer (distinct from the delivery
 * Humanizer 2.0 that handles pauses/typing/chunking). Ported from the
 * blader/humanizer + oneaway "humanizer" skills to менеджер's Russian sales voice:
 * it strips the AI "tells" that make a reply read like a chatbot — canned
 * openers/closers, sycophancy, corporate filler — WITHOUT touching meaning,
 * numbers, links or the client's own words.
 *
 * The heavy lifting (opinion, specificity, varied rhythm) is done by the prompt
 * directive HUMAN_VOICE_RULES in promptBuilder; this is the deterministic safety
 * net for tells that slip through the model. Cyrillic-safe: JS \b/\w do NOT match
 * Cyrillic, so word boundaries use [а-яё] classes / lookarounds. Pure.
 */

/**
 * Detection bank for the Reply Critic's `too_robotic` rule. Broader than what
 * {@link humanizeText} deletes — detection needn't be safe-to-remove, it only
 * flags. Matching any of these marks a reply as reading like a bot.
 */
export const AI_TELL_PHRASES: RegExp[] = [
  // Sycophancy: «отличный вопрос», «прекрасный выбор», «вы абсолютно правы».
  /(?:отличн|прекрасн|замечательн|классн)[а-яё]*\s+(?:вопрос|выбор)/i,
  /вы\s+(?:абсолютно|совершенно)\s+прав[а-яё]*/i,
  // Chatbot pleasantries.
  /рад[а-яё]*\s+(?:был[а-яё]*\s+)?(?:помочь|стараться|помогать)/i,
  /надеюсь[^.!?\n]*(?:помож|полезн|пригод)[а-яё]*/i,
  /обращайтесь,?\s+(?:если|в\s+любое|буду)/i,
  /если[^.!?\n]*вопрос[^.!?\n]*(?:обращайтесь|пишите|спрашивайте|не\s+стесняйтесь)/i,
  /чем\s+(?:ещё\s+|еще\s+)?(?:могу|я\s+могу)[^.!?\n]*помочь/i,
  /хорошего\s+(?:дня|вечера)/i,
  /(?:благодарю|спасибо)\s+за\s+(?:ваш[а-яё]*\s+)?(?:вопрос|обращени|сообщени|внимани)/i,
  /заранее\s+(?:спасибо|благодар[а-яё]*)/i,
  /с\s+уважением/i,
  // Corporate filler / canned openers.
  /(?:хочу|стоит|важно|хотел[а-яё]*\s+бы|нельзя\s+не)\s+(?:отметить|подчеркнуть|заметить|понимать)/i,
  /комплексн[а-яё]*\s+подход|индивидуальн[а-яё]*\s+подход|широк[а-яё]*\s+спектр|на\s+высш[а-яё]*\s+уровн|в\s+кратчайшие\s+сроки/i,
  // Overt AI self-identification (belt-and-suspenders; safety layer also blocks).
  /я\s+[—-]?\s*(?:искусственн[а-яё]*\s+интеллект|виртуальн[а-яё]*\s+ассистент|языков[а-яё]*\s+модель|чат[\s-]*бот)/i,
];

/** Count how many distinct AI "tells" appear in the text. */
export function countAiTells(text: string): number {
  return AI_TELL_PHRASES.reduce((n, re) => (re.test(text) ? n + 1 : n), 0);
}

/**
 * Deterministically strip the most common Russian AI "tells" from a reply. Only
 * removes clearly-removable canned phrasing; keeps every fact, number, link and
 * the client's own wording. Conservative by design — the prompt directive does
 * the real humanizing.
 */
export function humanizeText(input: string): string {
  if (!input) return input;
  let out = input;

  // 1) Long dashes → hyphen (in case this runs before the client style guard).
  out = out.replace(/[‒–—―−]/g, '-');

  // 2) Sycophantic / canned openers at the very start of the message. Require
  //    TERMINAL punctuation (!.…?) after «вопрос/выбор/правы» so we only strip a
  //    standalone flattery clause («Отличный вопрос!», «Прекрасный выбор.») and
  //    never a real noun-phrase subject like «Хороший выбор материалов сэкономит…»
  //    or a relative clause «Прекрасный выбор, который вы сделали, окупится…».
  out = out.replace(
    /^\s*(?:о[,!]?\s+)?(?:это\s+)?(?:очень\s+)?(?:отличн|прекрасн|замечательн|классн|хорош)[а-яё]*\s+(?:вопрос|выбор)\s*[!.…?]+\s*/i,
    '',
  );
  out = out.replace(/^\s*вы\s+(?:абсолютно|совершенно)\s+прав[а-яё]*\s*[!.…?]+\s*/i, '');
  //    Canned thank-you opener: «Спасибо за ваш вопрос!», «Благодарю за
  //    обращение.» — same terminal-punctuation rule so «Спасибо за заказ, начинаю»
  //    (comma, real content) is untouched.
  out = out.replace(
    /^\s*(?:большое\s+)?(?:спасибо|благодар[а-яё]*)\s+за\s+(?:ваш[а-яё]*\s+)?(?:вопрос[а-яё]*|обращени[а-яё]*|сообщени[а-яё]*)\s*[!.…?]+\s*/i,
    '',
  );

  // 3) Filler lead-ins at a sentence start: «Хочу отметить, что …», «Стоит
  //    сказать, что …», «Важно понимать, что …». Drop the lead-in, keep the
  //    clause, re-capitalize its first letter — but ONLY when it is a Cyrillic
  //    lowercase letter. A following URL («что https://…»), @handle, digit or a
  //    Latin brand name («что iPhone…») must keep its exact casing.
  out = out.replace(
    /(^|[.!?…]\s+)(?:хочу|хотел[а-яё]*\s+бы|стоит|важно|нельзя\s+не|хочется)\s+(?:отметить|подчеркнуть|заметить|сказать|понимать)[,]?\s+что\s+(\S)/gi,
    (_m: string, boundary: string, ch: string) => `${boundary}${/[а-яё]/.test(ch) ? ch.toUpperCase() : ch}`,
  );

  // 4) Chatbot closers — stripped ONLY as a complete standalone TRAILING sentence:
  //    the match must begin at a sentence boundary (^ or . ! ? …) and each branch
  //    is TIGHTLY bounded (no open-ended `[^.!?\n]*`) so it reaches end-of-text
  //    with no room to swallow comma/dash-fused real content. This keeps a
  //    phone/@handle/price/next-step that shares the line («Я всегда на связи,
  //    мой номер +7…», «Обращайтесь если что — цена 30000», «…пишите - вышлю
  //    реквизиты») fully intact. The leading boundary char is captured and
  //    restored, so the preceding sentence keeps its own punctuation. A
  //    variable-tail pleasantry that doesn't fit the tight shape is simply KEPT
  //    (the prompt directive + critic already discourage it) — correctness over
  //    aggressiveness.
  out = out.replace(
    /(^|[.!?…])\s*(?:надеюсь,?\s+(?:это\s+|эта\s+информация\s+|мой\s+ответ\s+|всё\s+это\s+)?(?:вам\s+)?(?:помож[а-яё]*|будет\s+полезн[а-яё]*|окаж[а-яё]*\s+полезн[а-яё]*|пригод[а-яё]*)(?:\s+вам)?|обращай(?:тесь|ся)(?:,?\s+(?:если\s+(?:что|нужно|понадоб[а-яё]*|будут?\s+(?:какие-то\s+)?вопрос[а-яё]*)|в\s+любое\s+время|в\s+любой\s+момент|когда\s+(?:угодно|удобно)))?|(?:буду\s+)?рад[а-яё]*\s+(?:был[а-яё]*\s+)?(?:вам\s+)?(?:помочь|стараться|помогать)|всегда\s+(?:на\s+связи|рад[а-яё]*\s+(?:помочь|помогать))|хорошего\s+(?:дня|вечера|настроени[а-яё]*)(?:\s+вам)?|чем\s+(?:ещё\s+|еще\s+)?(?:могу|я\s+могу)\s+(?:вам\s+)?помочь|заранее\s+(?:спасибо|благодар[а-яё]*)|спасибо\s+за\s+(?:ваш[а-яё]*\s+)?(?:вопрос[а-яё]*|обращени[а-яё]*|сообщени[а-яё]*|внимани[а-яё]*)|если\s+(?:будут?\s+|возникнут\s+|появятся\s+)?(?:какие-то\s+|дополнительн[а-яё]*\s+)?вопрос[а-яё]*,?\s+(?:обращай(?:тесь|ся)|пиш(?:ите|и)|спрашивай(?:те)?|не\s+стесняйтесь))\s*[.!?…]*\s*$/i,
    '$1',
  );

  // 5) (Removed) Corporate-filler word swaps like «на данный момент»→«сейчас» were
  //    dropped: «момент/время/сроки» can head a genitive NP («на данный момент
  //    оплаты», «в настоящее время года»), and a blind swap produced ungrammatical
  //    Russian («сейчас оплаты»). These phrases are discouraged by the prompt
  //    directive and flagged by the critic instead of being rewritten in place.

  // 6) Tidy: collapse repeated !/?, doubled spaces, space-before-punct, blank
  //    runs, and any dangling connector left where a closer was stripped.
  out = out
    .replace(/([!?])\1+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?…])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[\s,;:]+$/g, '')
    .trim();

  // 7) If step 2 exposed a lowercase first letter, capitalize it.
  if (out && /^[а-яё]/.test(out)) out = out[0].toUpperCase() + out.slice(1);

  // Never return an empty string (e.g. the reply was ONLY a canned closer).
  return out.trim() || input.trim();
}
