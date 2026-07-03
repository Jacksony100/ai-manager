import type { BuyingSignal } from './types';

/**
 * Buying-signal detector (roadmap §3). Cyrillic-safe. brief/receipt uploads are
 * detected from the adapter's placeholder text («[Заполненный бриф: …]», «[Чек об
 * оплате]») OR an explicit hasDocument flag from the caller.
 */

// NB: JS \b/\w do NOT work on Cyrillic — use substrings or [а-яё] classes.
const BUYING_PATTERNS: Array<{ type: BuyingSignal; re: RegExp }> = [
  { type: 'asks_price', re: /скольк[оа]\s+(?:стоит|будет|обойдётся|выйдет)|цен[аыуе]|прайс|стоимост|бюджет|за\s+сколько|ценник/i },
  // NB: not the bare word «оплат» — «интеграция оплаты» is a SERVICE, not a pay
  // request. Require a payment ACTION.
  { type: 'asks_payment', re: /как\s+(?:оплатить|платить)|давай(?:те)?\s+ссылк|реквизит|выстав[ьи]\s+сч[её]т|куда\s+(?:мне\s+)?(?:платить|оплатить|переводить|оплачивать)|готов[а-яё]*\s+(?:оплатить|платить)|хочу\s+оплатить|можно\s+(?:ли\s+)?оплатить|оплачу(?![а-яё])/i },
  { type: 'ready_to_start', re: /готов[а-яё]*\s+(?:начать|стартова|к\s+работе)|давай(?:те)?\s+(?:начн|старт|работать)|поехали|берём|беру|погнали|стартуем|можем\s+начать|хочу\s+начать/i },
  { type: 'asks_cases', re: /портфолио|кейс|примеры\s+работ|примеры\s+сайт|ваши\s+работы|что\s+(?:вы\s+)?делали|похожий\s+проект/i },
  { type: 'sent_brief', re: /заполненный\s+бриф|вот\s+бриф|заполнил\s+бриф|отправ[а-яё]*\s+бриф/i },
  { type: 'sent_receipt', re: /чек\s+об\s+оплате|вот\s+чек|оплатил,?\s+вот|прикрепил\s+чек|скинул\s+чек/i },
];

export function detectBuyingSignals(text: string, opts: { hasBrief?: boolean; hasReceipt?: boolean } = {}): BuyingSignal[] {
  const found = new Set<BuyingSignal>();
  for (const { type, re } of BUYING_PATTERNS) {
    if (re.test(text)) found.add(type);
  }
  if (opts.hasBrief) found.add('sent_brief');
  if (opts.hasReceipt) found.add('sent_receipt');
  return [...found];
}
