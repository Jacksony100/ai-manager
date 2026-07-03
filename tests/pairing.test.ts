import { describe, expect, it } from 'vitest';
import { buildExamplePairs } from '../src/ingestion/pairing';
import type { ParsedMessage } from '../src/ingestion/types';

function msg(
  direction: 'owner' | 'contact',
  text: string,
  date = new Date('2026-01-01T10:00:00Z'),
): ParsedMessage {
  return { externalId: null, direction, senderName: null, senderId: null, text, date };
}

describe('pairing', () => {
  it('builds a contact -> owner pair and merges consecutive blocks', () => {
    const pairs = buildExamplePairs([
      msg('contact', 'Привет', new Date('2026-01-01T10:00:00Z')),
      msg('contact', 'Сколько стоит сайт?', new Date('2026-01-01T10:00:10Z')),
      msg('owner', 'Смотри, зависит от задач.', new Date('2026-01-01T10:01:00Z')),
      msg('owner', 'Какую нишу делаем?', new Date('2026-01-01T10:02:00Z')),
    ]);

    expect(pairs).toHaveLength(1);
    expect(pairs[0].userMessage).toContain('Сколько стоит сайт?');
    expect(pairs[0].ownerReply).toContain('зависит от задач');
    expect(pairs[0].ownerReply).toContain('Какую нишу');
    expect(pairs[0].tags).toContain('price_question');
  });

  it('drops acknowledgement-only and too-short owner replies', () => {
    expect(
      buildExamplePairs([msg('contact', 'спасибо большое'), msg('owner', 'ок')]),
    ).toHaveLength(0);
    expect(
      buildExamplePairs([msg('contact', 'есть вопрос'), msg('owner', 'да, понял')]),
    ).toHaveLength(0);
  });

  it('does not merge owner messages separated by more than 10 minutes', () => {
    const pairs = buildExamplePairs([
      msg('contact', 'нужен телеграм бот для заявок', new Date('2026-01-01T10:00:00Z')),
      msg('owner', 'Окей, сделаем бота под заявки.', new Date('2026-01-01T10:01:00Z')),
      msg('owner', 'Это уже другой ответ через час.', new Date('2026-01-01T11:30:00Z')),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].ownerReply).toContain('сделаем бота');
    expect(pairs[0].ownerReply).not.toContain('через час');
  });

  it('flags pairs containing secrets as needs_review', () => {
    const pairs = buildExamplePairs([
      msg('contact', 'скинь ключ доступа'),
      msg('owner', 'вот ключ sk-abcdef0123456789ABCDEF для интеграции, держи'),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].action).toBe('needs_review');
    expect(pairs[0].ownerReply).toContain('[API_KEY]');
  });
});
