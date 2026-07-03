import { describe, expect, it } from 'vitest';
import { humanizeText, countAiTells } from '../src/agent/humanizer/humanizeText';

/**
 * Text-level Humanizer (ported blader/oneaway "humanizer" rules → менеджер's Russian
 * sales voice). Strips AI "tells" (canned openers/closers, sycophancy, corporate
 * filler) WITHOUT touching meaning, numbers or links. Cyrillic-safe.
 */

describe('humanizeText — sycophantic openers', () => {
  it('drops «Отличный вопрос!» and re-capitalizes the rest', () => {
    expect(humanizeText('Отличный вопрос! Давай разберём по шагам.')).toBe('Давай разберём по шагам.');
  });

  it('drops «Прекрасный выбор!» opener', () => {
    expect(humanizeText('Прекрасный выбор! Сделаем лендинг за неделю.')).toBe('Сделаем лендинг за неделю.');
  });

  it('drops «Вы абсолютно правы.» opener', () => {
    expect(humanizeText('Вы абсолютно правы. Тут нужен отдельный модуль оплаты.')).toBe(
      'Тут нужен отдельный модуль оплаты.',
    );
  });

  it('does NOT strip a bare «вы правы» without the intensifier', () => {
    const t = 'Вы правы насчёт сроков, давай сдвинем на неделю.';
    expect(humanizeText(t)).toBe(t);
  });

  it('does NOT strip «Хороший план» (not вопрос/выбор)', () => {
    const t = 'Хороший план, давай так и сделаем.';
    expect(humanizeText(t)).toBe(t);
  });

  it('does NOT strip a natural «Конечно, ...»', () => {
    const t = 'Конечно, помогу с интеграцией CRM.';
    expect(humanizeText(t)).toBe(t);
  });
});

describe('humanizeText — filler lead-ins', () => {
  it('drops «Хочу отметить, что …» at the start', () => {
    expect(humanizeText('Хочу отметить, что аудит бесплатный.')).toBe('Аудит бесплатный.');
  });

  it('drops «Стоит отметить, что …» mid-message and keeps the first sentence', () => {
    expect(humanizeText('Давай так. Стоит отметить, что бюджет поймём после аудита.')).toBe(
      'Давай так. Бюджет поймём после аудита.',
    );
  });

  it('drops «Важно понимать, что …»', () => {
    expect(humanizeText('Важно понимать, что сроки зависят от объёма.')).toBe(
      'Сроки зависят от объёма.',
    );
  });

  it('does NOT strip a meaningful «важно, что …» (no lead-in verb)', () => {
    const t = 'Важно, что у тебя уже есть тексты и фото.';
    expect(humanizeText(t)).toBe(t);
  });
});

describe('humanizeText — chatbot closers', () => {
  it('drops «Надеюсь, это поможет!» at the end', () => {
    expect(humanizeText('Соберём смету после аудита. Надеюсь, это поможет!')).toBe(
      'Соберём смету после аудита.',
    );
  });

  it('drops «Обращайтесь, если что.»', () => {
    expect(humanizeText('Всё готово к старту. Обращайтесь, если что.')).toBe('Всё готово к старту.');
  });

  it('drops «Буду рад помочь!»', () => {
    expect(humanizeText('Давай начнём с бесплатного разбора. Буду рад помочь!')).toBe(
      'Давай начнём с бесплатного разбора.',
    );
  });

  it('drops «Чем ещё могу помочь?»', () => {
    expect(humanizeText('Лендинг сделаем за неделю. Чем ещё могу помочь?')).toBe(
      'Лендинг сделаем за неделю.',
    );
  });

  it('drops «Хорошего дня!»', () => {
    expect(humanizeText('Скину вилку по цене завтра. Хорошего дня!')).toBe('Скину вилку по цене завтра.');
  });

  it('drops a «Спасибо за ваш вопрос!» opener', () => {
    expect(humanizeText('Спасибо за ваш вопрос! Давай разберём по шагам.')).toBe('Давай разберём по шагам.');
  });

  it('drops a plural «Спасибо за ваши вопросы!» opener', () => {
    expect(humanizeText('Спасибо за ваши вопросы! Отвечаю по порядку.')).toBe('Отвечаю по порядку.');
  });

  it('drops a «Заранее спасибо!» closer', () => {
    expect(humanizeText('Скину смету завтра. Заранее спасибо!')).toBe('Скину смету завтра.');
  });

  it('drops a «Спасибо за внимание.» closer', () => {
    expect(humanizeText('Отправил КП. Спасибо за внимание.')).toBe('Отправил КП.');
  });

  it('keeps «Спасибо за заказ, начинаю работу» (real content, not a canned tell)', () => {
    const t = 'Спасибо за заказ, начинаю работу.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «Спасибо за оплату 5000, начинаю» (data + real next step)', () => {
    const t = 'Спасибо за оплату 5000, начинаю.';
    expect(humanizeText(t)).toBe(t);
  });

  it('drops an informal «если что, пиши» closer', () => {
    expect(humanizeText('Отправил вводные. Если будут вопросы, пиши.')).toBe('Отправил вводные.');
  });

  it('KEEPS a closer that carries a next step («…обсудим на аудите»)', () => {
    const t = 'Накидаю структуру. Если будут вопросы по цене, обсудим на аудите.';
    expect(humanizeText(t)).toBe(t);
  });
});

describe('humanizeText — corporate temporal phrases are NOT rewritten (removed swap)', () => {
  // Blind word swaps broke genitive NPs («на данный момент оплаты» → «сейчас
  // оплаты»), so they were removed. The phrases are left intact.
  it('keeps «на данный момент оплаты» (genitive NP) intact', () => {
    const t = 'Сумма зафиксирована на данный момент оплаты.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «в настоящее время года» intact', () => {
    const t = 'Живу в настоящее время года.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «в кратчайшие сроки» intact', () => {
    const t = 'Сделаю в кратчайшие сроки.';
    expect(humanizeText(t)).toBe(t);
  });
});

describe('humanizeText — safety / no-op on clean text', () => {
  it('leaves a clean human reply untouched', () => {
    const t = 'Да, лендинг под барбершоп сделаем. По цене дам вилку после аудита. Есть уже фото и тексты?';
    expect(humanizeText(t)).toBe(t);
  });

  it('does not touch numbers or a price range', () => {
    const t = 'Такой проект обычно 70000-90000 ₽ в зависимости от объёма. Обсудим на аудите?';
    expect(humanizeText(t)).toBe(t);
  });

  it('normalizes a long dash to a hyphen', () => {
    expect(humanizeText('Сделаем лендинг — быстро и без воды.')).toBe('Сделаем лендинг - быстро и без воды.');
  });

  it('never returns empty when the message was only a canned closer', () => {
    expect(humanizeText('Буду рад помочь!')).toBe('Буду рад помочь!');
  });

  it('preserves the trailing question (CTA) of a good reply', () => {
    const t = 'Понял задачу. Какая у тебя ниша?';
    expect(humanizeText(t)).toBe(t);
  });
});

describe('humanizeText — regression: never mangle a real sentence (review fixes)', () => {
  // BUG 1: `обращаться` is an ordinary verb; a final sentence using it must NOT
  // be deleted just because it contains «обращайтесь/обращайся».
  it('keeps a next-step sentence that merely contains «обращайтесь»', () => {
    const t = 'Сделаю за 3 дня. Обращайтесь, я подготовлю смету и пришлю ссылку на оплату.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «обращайтесь в юротдел» (ordinary directive, not a pleasantry)', () => {
    const t = 'По договору обращайтесь в юротдел.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a negated «не обращайся к конкурентам …»', () => {
    const t = 'Не обращайся к конкурентам, мы сделаем лучше и дешевле.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a phone number after «обращайтесь в поддержку»', () => {
    const t = 'Цена 100000. Обращайтесь в поддержку по телефону 88001234567.';
    expect(humanizeText(t)).toBe(t);
  });

  it('still strips a real «обращайтесь, если что» closer', () => {
    expect(humanizeText('Всё готово к старту. Обращайтесь, если что.')).toBe('Всё готово к старту.');
  });

  // BUG 2/3: the opener strip must require terminal punctuation, so a noun-phrase
  // subject «Хороший выбор материалов …» / relative clause is never truncated.
  it('keeps «Хороший выбор материалов сэкономит …» (noun-phrase subject)', () => {
    const t = 'Хороший выбор материалов сэкономит вам 30% бюджета.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «Прекрасный выбор, который вы сделали, …» (relative clause)', () => {
    const t = 'Прекрасный выбор, который вы сделали, окупится за месяц.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a comma-joined «Вы абсолютно правы, тут …» (no terminal punctuation)', () => {
    const t = 'Вы абсолютно правы, тут стоит начать с CRM.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «Хороший вопрос цены решается на брифе» (бare space after вопрос)', () => {
    const t = 'Хороший вопрос цены решается на брифе.';
    expect(humanizeText(t)).toBe(t);
  });
});

describe('humanizeText — regression: closers must not eat fused real content (audit fixes)', () => {
  // The closer strip must NEVER delete a phone, @handle, price, link or next-step
  // that shares the sentence/line with a pleasantry.
  it('keeps a phone number fused with «всегда на связи»', () => {
    const t = 'Я всегда на связи, мой номер +7 999 111-22-33.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a Telegram @handle fused with «всегда на связи»', () => {
    const t = 'Я всегда на связи в телеграме @demo_sales, пишите.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a next step after «обращайтесь, если что, я подготовлю расчёт»', () => {
    const t = 'Пришлю смету завтра. Обращайтесь, если что, я подготовлю расчёт по вашему ТЗ.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a deadline fused with «хорошего дня»', () => {
    const t = 'Отправил КП вам на почту, хорошего дня и жду обратной связи до пятницы.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps an invitation fused with «хорошего дня вам»', () => {
    const t = 'Наш адрес: ул. Ленина 1. Хорошего дня вам, ждём в гости.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a commitment after a dash-joined «обращайтесь если решите»', () => {
    const t = 'Спасибо. Обращайтесь если решите - подготовлю смету.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps a price + card fused with «обращайтесь если что»', () => {
    const t = 'Договорились. Обращайтесь если что - цена 30000, оплата на карту 1234.';
    expect(humanizeText(t)).toBe(t);
  });

  it('keeps «вышлю реквизиты для оплаты» after «если … вопросы … пишите»', () => {
    const t = 'Отправил КП. Если будут вопросы по договору, пишите - вышлю реквизиты для оплаты.';
    expect(humanizeText(t)).toBe(t);
  });

  // But a genuine standalone pleasantry sentence IS still removed.
  it('still strips a clean standalone «Надеюсь, это поможет!»', () => {
    expect(humanizeText('Соберём смету после аудита. Надеюсь, это поможет!')).toBe(
      'Соберём смету после аудита.',
    );
  });

  it('still strips a clean standalone «Хорошего дня!»', () => {
    expect(humanizeText('Скину вилку по цене завтра. Хорошего дня!')).toBe('Скину вилку по цене завтра.');
  });

  it('still strips a clean standalone «Чем ещё могу помочь?»', () => {
    expect(humanizeText('Лендинг сделаем за неделю. Чем ещё могу помочь?')).toBe('Лендинг сделаем за неделю.');
  });
});

describe('humanizeText — regression: filler lead-in must not corrupt links/brands (audit fixes)', () => {
  it('keeps a URL lowercase after «важно понимать, что https://…»', () => {
    expect(humanizeText('Важно понимать, что https://pay.me/x - единственная ссылка.')).toBe(
      'https://pay.me/x - единственная ссылка.',
    );
  });

  it('keeps a Latin brand name casing after «хотел бы заметить, что iPhone…»', () => {
    expect(humanizeText('Хотел бы заметить, что iPhone не поддерживается.')).toBe(
      'iPhone не поддерживается.',
    );
  });
});

describe('humanizeText — invariant: never drops data (fuzz matrix)', () => {
  // A real sentence carrying a data token, followed by a canned closer that
  // SHOULD be strippable. The data token must always survive; output is never
  // longer than input and never empty.
  const DATA_SENTENCES: Array<[string, string]> = [
    ['Цена 30000 рублей.', '30000'],
    ['Оплата на карту 1234.', '1234'],
    ['Ссылка https://pay.me/abc.', 'https://pay.me/abc'],
    ['Пиши в телеграм @demo_sales.', '@demo_sales'],
    ['Мой номер +7 999 111-22-33.', '111-22-33'],
    ['Смету пришлю до 15 марта.', '15'],
    ['Реквизиты ИНН 7701234567.', '7701234567'],
  ];
  const CLOSERS = [
    'Надеюсь, это поможет!',
    'Обращайтесь, если что.',
    'Буду рад помочь!',
    'Хорошего дня!',
    'Чем ещё могу помочь?',
    'Если будут вопросы, пишите.',
    'Всегда на связи.',
    'Заранее спасибо!',
    'Спасибо за внимание.',
  ];
  for (const [sentence, token] of DATA_SENTENCES) {
    for (const closer of CLOSERS) {
      const input = `${sentence} ${closer}`;
      it(`keeps «${token}» in "${input}"`, () => {
        const out = humanizeText(input);
        expect(out, input).toContain(token);
        expect(out.length).toBeLessThanOrEqual(input.length);
        expect(out.length).toBeGreaterThan(0);
      });
    }
  }

  // Data FUSED into the same sentence/line as a pleasantry — the hardest case.
  const FUSED: Array<[string, string[]]> = [
    ['Всегда на связи, мой номер +7 999 111-22-33.', ['+7', '111-22-33']],
    ['Договорились. Обращайтесь если что - цена 30000, карта 1234.', ['30000', '1234']],
    ['Отправил КП. Если будут вопросы, пишите - вышлю реквизиты 7701234567.', ['7701234567']],
    ['Хорошего дня и жду оплату 5000 до пятницы.', ['5000']],
    ['Пришлю смету завтра. Обращайтесь, если что, я подготовлю расчёт по ТЗ @demo_manager.', ['@demo_manager']],
  ];
  for (const [input, toks] of FUSED) {
    it(`keeps fused data ${JSON.stringify(toks)} in "${input}"`, () => {
      const out = humanizeText(input);
      for (const t of toks) expect(out, input).toContain(t);
    });
  }
});

describe('countAiTells', () => {
  it('counts distinct AI tells', () => {
    const bot = 'Отличный вопрос! Рад помочь. Надеюсь, это поможет, обращайтесь если что.';
    expect(countAiTells(bot)).toBeGreaterThanOrEqual(2);
  });

  it('is zero for a clean human reply', () => {
    expect(countAiTells('Давай начнём с бесплатного аудита, скину структуру завтра.')).toBe(0);
  });
});
