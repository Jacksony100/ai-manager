import { describe, expect, it } from 'vitest';
import {
  detectOwner,
  extractMessages,
  normalizeTelegramText,
  parseTelegramJson,
} from '../src/ingestion/telegramParser';

describe('telegram parser', () => {
  it('normalizes string and entity-array text', () => {
    expect(normalizeTelegramText('привет')).toBe('привет');
    expect(
      normalizeTelegramText(['смотри ', { type: 'bold', text: 'цена' }, { type: 'plain', text: ' 3000' }]),
    ).toBe('смотри цена 3000');
    expect(normalizeTelegramText(null)).toBe('');
  });

  it('detects the owner by alias', () => {
    expect(detectOwner('менеджер', ['менеджер', 'Owner'])).toBe(true);
    expect(detectOwner('@TheDemo', ['TheDemo'])).toBe(true);
    expect(detectOwner('Клиент', ['менеджер'])).toBe(false);
    expect(detectOwner(null, ['менеджер'])).toBe(false);
  });

  it('drops service events and empty/media messages', () => {
    const chat = {
      messages: [
        { id: 1, type: 'service', text: '' },
        { id: 2, type: 'message', from: 'Клиент', text: 'Сколько стоит сайт?' },
        { id: 3, type: 'message', from: 'менеджер', text: '' },
        { id: 4, type: 'message', from: 'менеджер', text: ['смотри, ', { type: 'plain', text: 'зависит от задач' }] },
      ],
    };
    const messages = extractMessages(chat, ['менеджер']);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ direction: 'contact', text: 'Сколько стоит сайт?' });
    expect(messages[1]).toMatchObject({ direction: 'owner', text: 'смотри, зависит от задач' });
  });

  it('detectOwner matches full display names by whole-word alias, not substrings', () => {
    expect(detectOwner('менеджер Иванов', ['менеджер'])).toBe(true); // whole word inside full name
    expect(detectOwner('менеджер И.', ['менеджер'])).toBe(true);
    expect(detectOwner('@TheDemo', ['TheDemo'])).toBe(true);
    expect(detectOwner('менеджерий Петров', ['менеджер'])).toBe(false); // substring, not whole word
    expect(detectOwner('Мария', ['Я'])).toBe(false); // 1-char alias never substring-matches
    expect(detectOwner('Я', ['Я'])).toBe(true);
  });

  it('detects the owner in a full export by full display name (whole-word alias + ownerNameHint)', () => {
    const result = parseTelegramJson(
      {
        personal_information: { first_name: 'менеджер', last_name: 'Иванов' },
        chats: {
          list: [
            {
              name: 'Клиент',
              type: 'personal_chat',
              id: 1,
              messages: [
                { id: 1, type: 'message', from: 'Клиент', text: 'нужен лендинг для психолога' },
                {
                  id: 2,
                  type: 'message',
                  from: 'менеджер Иванов', // FULL display name, not an exact alias
                  text: 'Смотри, нужна упаковка. Какая ниша и сроки?',
                },
              ],
            },
          ],
        },
      },
      ['менеджер', 'Owner', 'TheDemo', 'Я'], // exact "менеджер Иванов" is NOT listed
    );

    expect(result.ownerNameHint).toBe('менеджер Иванов');
    expect(result.chats).toHaveLength(1);
    expect(result.chats[0].messages.map((m) => m.direction)).toEqual(['contact', 'owner']);
  });

  it('parses a single-chat export object', () => {
    const result = parseTelegramJson(
      {
        name: 'Клиент',
        type: 'personal_chat',
        id: 777,
        messages: [{ id: 1, type: 'message', from: 'Клиент', text: 'нужен бот' }],
      },
      ['менеджер'],
    );
    expect(result.chats).toHaveLength(1);
    expect(result.chats[0].title).toBe('Клиент');
    expect(result.chats[0].messages[0].direction).toBe('contact');
  });
});
