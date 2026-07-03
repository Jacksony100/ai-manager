import { describe, expect, it } from 'vitest';
import { buildOffTopicReply, offTopicHumorFallback, personaDeflection } from '../src/agent/offTopic';

// Force the "no live LLM answer" branch by supplying a chat that returns '' —
// then the deterministic humorous fallback (spec §1.10) kicks in.
const noAnswer = { chat: async () => '' };

describe('offtopicReply (spec §1.10) — humor then back to the project', () => {
  it('reacts to "а вы вообще человек?" with a short joke and a bridge', async () => {
    const reply = await buildOffTopicReply('а вы вообще человек?', noAnswer);
    expect(reply.toLowerCase()).toContain('брифы');
    expect(reply.toLowerCase()).toContain('ниша'); // bridge back to work
    expect(reply.toLowerCase()).toMatch(/ва[сш]/); // «вы» tone kept (вас / вашей)
    expect(reply).not.toMatch(/[—–]/); // no long dash
    expect(reply).not.toContain('**'); // no markdown bold
  });

  it('reacts to "расскажи анекдот"', async () => {
    const reply = await buildOffTopicReply('расскажи анекдот', noAnswer);
    expect(reply.toLowerCase()).toContain('анекдот');
    expect(reply.toLowerCase()).toContain('ниша');
  });

  it('handles "а ты спишь?"', async () => {
    const reply = await buildOffTopicReply('а ты спишь?', noAnswer);
    expect(reply.toLowerCase()).toContain('менеджеру');
  });

  it('offTopicHumorFallback returns null for a non-off-topic message', () => {
    expect(offTopicHumorFallback('сколько стоит сайт для кофейни')).toBeNull();
  });

  it('falls back to the plain bridge when nothing matches', async () => {
    const reply = await buildOffTopicReply('погода сегодня', noAnswer);
    expect(reply.toLowerCase()).toContain('ниша');
  });

  it('never returns an empty/dry reply for unmatched off-topic (bot must not look dead)', async () => {
    const reply = await buildOffTopicReply('как делать сальто', noAnswer);
    expect(reply.trim().length).toBeGreaterThan(25);
    expect(reply.toLowerCase()).toContain('ниша'); // bridge back to work
    expect(reply).not.toMatch(/[—–]/);
  });

  it('politics gets a deflection, not a political answer', async () => {
    const reply = await buildOffTopicReply('что думаешь про выборы президента?', {
      chat: async () => 'LLM_POLITICAL_ANSWER_MARKER',
    });
    expect(reply).not.toContain('LLM_POLITICAL_ANSWER_MARKER'); // never answers politics on merits
    expect(reply.toLowerCase()).toMatch(/политик|выбор|не советчик|не комментир/);
    expect(reply.toLowerCase()).toContain('ниша'); // still bridges back to work
  });

  it('personaDeflection deflects politics without an opinion', () => {
    expect(personaDeflection('выборы президента').toLowerCase()).toMatch(/политик|выбор/);
    expect(personaDeflection('как делать сальто').length).toBeGreaterThan(10);
  });
});

describe('offtopic provocations (spec §7) — live answer, never dry, no long dash / markdown', () => {
  const PROVOCATIONS = [
    'почему так долго отвечаете?',
    'что умеешь?',
    'скинь цену сразу',
    'а можно быстрее?',
    'ты вообще человек?',
    'расскажи анекдот',
    'а если без брифа?',
    'дорого',
  ];

  it('every common test provocation has a non-dry humorous fallback', () => {
    for (const text of PROVOCATIONS) {
      const reply = offTopicHumorFallback(text);
      expect(reply, text).not.toBeNull();
      expect((reply as string).trim().length).toBeGreaterThan(15);
    }
  });

  it('no fallback phrase contains a long dash, markdown bold or stray asterisks', () => {
    for (const text of PROVOCATIONS) {
      const reply = offTopicHumorFallback(text) as string;
      expect(reply, text).not.toMatch(/[—–]/);
      expect(reply, text).not.toContain('**');
      expect(reply, text).not.toMatch(/\*/);
    }
  });

  it('"почему так долго?" owns the pause and bridges back', async () => {
    const reply = await buildOffTopicReply('почему так долго отвечаете?', noAnswer);
    expect(reply.toLowerCase()).toMatch(/паузу|по делу/);
    expect(reply.toLowerCase()).toContain('ниша'); // bridge
    expect(reply).not.toMatch(/[—–]/);
  });

  it('"что умеешь?" answers with services, then bridges', async () => {
    const reply = await buildOffTopicReply('что умеешь?', noAnswer);
    expect(reply.toLowerCase()).toMatch(/умею|crm|сайт/);
    expect(reply.toLowerCase()).toContain('ниша');
  });

  it('"скинь цену сразу" does not blurt a number, asks for scope', async () => {
    const reply = await buildOffTopicReply('скинь цену сразу', noAnswer);
    expect(reply.toLowerCase()).toMatch(/цен|запуск|функц/);
    expect(reply).not.toMatch(/[—–]/);
  });

  it('"а можно быстрее?" stays friendly', async () => {
    const reply = await buildOffTopicReply('а можно быстрее?', noAnswer);
    expect(reply.toLowerCase()).toContain('быстрее');
  });
});
