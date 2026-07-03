import { describe, expect, it } from 'vitest';
import { mergeTinyChunks, planHumanChunks, splitByParagraphsAndMeaning } from '../src/agent/humanizer';

/**
 * Human chunk planner (spec §15, §29.2): split by meaning, keep payment/identity
 * as one message, merge tiny fragments, never drop content.
 */

describe('planHumanChunks', () => {
  const threeBlocks = [
    'Да, понял. Тут нужен сайт под доставку.',
    'Я бы разложил на 3 блока: меню, заявки, интеграция с Telegram.',
    'Уточните город, меню и сроки запуска.',
  ].join('\n\n');

  it('splits a 3-paragraph reply into 3 chunks', () => {
    const chunks = planHumanChunks({ text: threeBlocks, scenario: 'normal_reply', maxChunkLength: 520, maxChunks: 4, chunkingEnabled: true });
    expect(chunks).toHaveLength(3);
  });

  it('payment stays a single message', () => {
    const chunks = planHumanChunks({ text: threeBlocks, scenario: 'payment', maxChunkLength: 520, maxChunks: 4, chunkingEnabled: true });
    expect(chunks).toHaveLength(1);
  });

  it('chunking disabled → one chunk', () => {
    const chunks = planHumanChunks({ text: threeBlocks, scenario: 'normal_reply', maxChunkLength: 520, maxChunks: 4, chunkingEnabled: false });
    expect(chunks).toHaveLength(1);
  });

  it('merges a tiny trailing fragment into the previous chunk', () => {
    const text = 'Да, понял, тут нужен нормальный лендинг под доставку еды.\n\nОк';
    const chunks = planHumanChunks({ text, scenario: 'normal_reply', maxChunkLength: 520, maxChunks: 4, chunkingEnabled: true });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('Ок');
  });

  it('never exceeds maxChunks (overflow folded into the last chunk)', () => {
    const many = ['Блок раз про задачу.', 'Блок два про структуру.', 'Блок три про сроки.', 'Блок четыре про бюджет.', 'Блок пять с вопросом?'].join('\n\n');
    const chunks = planHumanChunks({ text: many, scenario: 'normal_reply', maxChunkLength: 520, maxChunks: 3, chunkingEnabled: true });
    expect(chunks.length).toBeLessThanOrEqual(3);
    // No content lost — the last block's text survives in the tail chunk.
    expect(chunks.join(' ')).toContain('бюджет');
    expect(chunks.join(' ')).toContain('вопросом');
  });
});

describe('splitByParagraphsAndMeaning / mergeTinyChunks', () => {
  it('length-splits a single over-long block', () => {
    const long = 'Предложение. '.repeat(80); // ~1040 chars, no blank lines
    const parts = splitByParagraphsAndMeaning(long, 300);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(300);
  });

  it('keeps normal-sized chunks apart', () => {
    const merged = mergeTinyChunks(['Первый нормальный кусок текста тут.', 'Второй нормальный кусок текста тут.'], 42, 520);
    expect(merged).toHaveLength(2);
  });
});
