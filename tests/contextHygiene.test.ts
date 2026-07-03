import { describe, expect, it } from 'vitest';
import { fingerprint, hygieneStyleContext } from '../src/retrieval/contextHygiene';

describe('contextHygiene', () => {
  it('normalizes fingerprints across case and whitespace', () => {
    expect(fingerprint('  Нужен   САЙТ  ')).toBe(fingerprint('нужен сайт'));
  });

  it('drops exact/near-duplicate examples', () => {
    const { examples } = hygieneStyleContext(
      [
        { userMessage: 'Сколько стоит сайт?', ownerReply: 'Смотри, зависит от задачи.' },
        { userMessage: 'сколько  стоит   сайт?', ownerReply: 'СМОТРИ, зависит от задачи.' },
        { userMessage: 'А сроки?', ownerReply: 'Обычно пара недель.' },
      ],
      [],
      false,
    );
    expect(examples).toHaveLength(2);
    expect(examples[1].userMessage).toBe('А сроки?');
  });

  it('drops a style chunk that just repeats an example reply', () => {
    const { styleChunks } = hygieneStyleContext(
      [{ userMessage: 'Вопрос', ownerReply: 'Давай по рабочей задаче.' }],
      [
        { title: null, content: 'Давай по рабочей задаче.' },
        { title: 'phrase', content: 'по сути' },
      ],
      false,
    );
    expect(styleChunks.map((chunk) => chunk.content)).toEqual(['по сути']);
  });

  it('redacts PII in retrieved text when redact=true (defense in depth)', () => {
    const { examples } = hygieneStyleContext(
      [{ userMessage: 'мой номер +7 999 123 45 67', ownerReply: 'ок, записал' }],
      [],
      true,
    );
    expect(examples[0].userMessage).toContain('[PHONE]');
    expect(examples[0].userMessage).not.toMatch(/999.*123.*45.*67/);
  });

  it('keeps distinct examples that only differ in a redacted PII value', () => {
    const { examples } = hygieneStyleContext(
      [
        { userMessage: 'Мой номер +7 999 100 11 22', ownerReply: 'Понял, записал' },
        { userMessage: 'Мой номер +7 888 200 33 44', ownerReply: 'Понял, записал' },
      ],
      [],
      true,
    );
    // Both redact to "[PHONE]" but are distinct pairs — neither must be dropped.
    expect(examples).toHaveLength(2);
    expect(examples[0].userMessage).toContain('[PHONE]');
  });

  it('leaves text intact when redact=false', () => {
    const { examples } = hygieneStyleContext(
      [{ userMessage: 'обычный текст', ownerReply: 'ответ' }],
      [],
      false,
    );
    expect(examples[0].userMessage).toBe('обычный текст');
  });
});
