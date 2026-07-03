import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { streamOwnerMessagesFromJson } from '../src/ingestion/streamingTelegramJson';

function writeTmp(content: string): { dir: string; file: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'spj-'));
  const file = path.join(dir, 'result.json');
  writeFileSync(file, content, 'utf8');
  return { dir, file };
}

describe('streamOwnerMessagesFromJson', () => {
  it('extracts owner messages from a full export (personal_information → owner alias)', async () => {
    const sample = JSON.stringify({
      personal_information: { first_name: 'менеджер', last_name: 'И' },
      chats: {
        list: [
          {
            name: 'Client A',
            type: 'personal_chat',
            messages: [
              { id: 1, type: 'message', from: 'Client A', text: 'Сколько лендинг?' },
              { id: 2, type: 'message', from: 'менеджер И', text: 'Аудит 3000, потом ТЗ 10000.' },
              { id: 3, type: 'service', from: 'менеджер И', text: 'joined' },
            ],
          },
          {
            name: 'Client B',
            type: 'personal_chat',
            messages: [
              { id: 4, type: 'message', from: 'Client B', text: ['нужен ', { type: 'bold', text: 'бот' }] },
              { id: 5, type: 'message', from: 'менеджер И', text: 'Бота сделаю, от 20000.' },
            ],
          },
        ],
      },
    });
    const { dir, file } = writeTmp(sample);
    try {
      const r = await streamOwnerMessagesFromJson(file, ['Owner'], 'medium');
      expect(r.chats).toBe(2);
      expect(r.messages).toBe(4); // service event skipped; media caption counted
      expect(r.ownerMessages).toBe(2);
      expect(r.contactMessages).toBe(2);
      const owner = r.ownerTexts.join(' | ');
      expect(owner).toContain('Аудит 3000');
      expect(owner).toContain('от 20000');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles a single-chat export with an explicit alias', async () => {
    const sample = JSON.stringify({
      name: 'Client',
      type: 'personal_chat',
      id: 1,
      messages: [
        { id: 1, type: 'message', from: 'Client', text: 'привет' },
        { id: 2, type: 'message', from: 'менеджер', text: 'на связи, что нужно?' },
      ],
    });
    const { dir, file } = writeTmp(sample);
    try {
      const r = await streamOwnerMessagesFromJson(file, ['менеджер'], 'low');
      expect(r.chats).toBe(1);
      expect(r.ownerMessages).toBe(1);
      expect(r.ownerTexts[0]).toContain('на связи');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps only a bounded recent window of owner text', async () => {
    const messages = [];
    for (let i = 0; i < 400; i += 1) {
      messages.push({ id: i, type: 'message', from: 'менеджер', text: `сообщение номер ${i} ` + 'x'.repeat(200) });
    }
    const sample = JSON.stringify({ name: 'C', type: 'personal_chat', id: 1, messages });
    const { dir, file } = writeTmp(sample);
    try {
      const r = await streamOwnerMessagesFromJson(file, ['менеджер'], 'low', { windowChars: 5000 });
      expect(r.ownerMessages).toBe(400); // counted all
      const total = r.ownerTexts.join('\n').length;
      expect(total).toBeLessThanOrEqual(5200); // but stored text is bounded
      // the window keeps the NEWEST messages
      expect(r.ownerTexts[r.ownerTexts.length - 1]).toContain('номер 399');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
