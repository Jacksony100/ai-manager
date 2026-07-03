import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/agent/llm', () => ({
  llmChat: vi.fn(async () => 'ЗНАНИЯ '.repeat(2000)), // ~14k chars -> must be capped
}));

import { distillKnowledgeBase } from '../src/memory/knowledgeBase';
import { buildResponsePrompt } from '../src/agent/promptBuilder';

describe('distillKnowledgeBase', () => {
  it('returns empty (no LLM call) when there are no owner messages', async () => {
    const r = await distillKnowledgeBase(['   ', '']);
    expect(r.content).toBe('');
    expect(r.ownerMessageCount).toBe(0);
  });

  it('caps the KB to 6000 chars and counts owner messages', async () => {
    const r = await distillKnowledgeBase(['Услуги: сайты и CRM', 'Аудит проекта 3000 руб']);
    expect(r.ownerMessageCount).toBe(2);
    expect(r.content.length).toBeGreaterThan(0);
    expect(r.content.length).toBeLessThanOrEqual(6000);
  });
});

describe('buildResponsePrompt — knowledge base injection', () => {
  it('injects the KB section when present, above lead memory', () => {
    const prompt = buildResponsePrompt('шаг', { knowledgeBase: 'Услуги: сайты. Аудит 3000 руб.' });
    expect(prompt).toContain('БАЗА ЗНАНИЙ МЕНЕДЖЕРА');
    expect(prompt).toContain('Аудит 3000 руб');
  });

  it('omits the KB section when absent', () => {
    const prompt = buildResponsePrompt('шаг', { knowledgeBase: null });
    expect(prompt).not.toContain('БАЗА ЗНАНИЙ МЕНЕДЖЕРА');
  });
});
