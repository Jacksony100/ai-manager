import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/settings/settingsService', () => ({
  getAiSettings: vi.fn(async () => ({ offTopicMode: 'short_answer_and_bridge' })),
}));
vi.mock('../src/settings/templates', () => ({
  getTemplateBody: vi.fn(async () => 'Я больше про проекты — какая у вас ниша?'),
}));

import { buildOffTopicReply } from '../src/agent/offTopic';

describe('buildOffTopicReply (spec §8) — answer softly, then bridge back', () => {
  it('appends the bridge to a short answer instead of hard-refusing', async () => {
    const reply = await buildOffTopicReply('А рецепт рульки подскажешь?', {
      chat: async () => 'Рульку обычно долго томят с солью и специями.',
    });
    expect(reply).toContain('Рульку');
    expect(reply.toLowerCase()).toContain('ниша');
    expect(reply).not.toContain('не подсказываю');
  });

  it('adds a soft disclaimer for sensitive (medical/legal/financial) topics', async () => {
    const reply = await buildOffTopicReply('какие таблетки от давления пить?', {
      chat: async () => 'Обычно это назначает врач индивидуально.',
    });
    expect(reply.toLowerCase()).toContain('специалист');
  });

  it('falls back to the bridge template when no answer is produced', async () => {
    const reply = await buildOffTopicReply('оффтоп', { chat: async () => '' });
    expect(reply).toContain('ниша');
  });
});
