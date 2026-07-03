import { describe, expect, it } from 'vitest';
import { rankExamples, type ExampleMatch } from '../src/style-memory/conversationExampleService';

function match(partial: Partial<ExampleMatch>): ExampleMatch {
  return {
    id: partial.id ?? 'x',
    userMessage: partial.userMessage ?? 'u',
    ownerReply: partial.ownerReply ?? 'o',
    userIntent: partial.userIntent ?? null,
    qualityScore: partial.qualityScore ?? 0,
    score: partial.score ?? 0,
  };
}

describe('rankExamples', () => {
  const high = match({ id: 'A', score: 0.8, qualityScore: 0.9, userIntent: 'price_question' });
  const low = match({ id: 'B', score: 0.82, qualityScore: 0.1, userIntent: 'other' });

  it('lets stored qualityScore reorder near-equal similarity', () => {
    const ranked = rankExamples([low, high], null, 0.1);
    expect(ranked.map((m) => m.id)).toEqual(['A', 'B']); // 0.89 > 0.83
  });

  it('with qualityWeight=0 falls back to pure similarity order', () => {
    const ranked = rankExamples([low, high], null, 0);
    expect(ranked.map((m) => m.id)).toEqual(['B', 'A']); // 0.82 > 0.80
  });

  it('applies a small boost for intent match', () => {
    const a = match({ id: 'A', score: 0.8, qualityScore: 0, userIntent: 'price_question' });
    const b = match({ id: 'B', score: 0.83, qualityScore: 0, userIntent: 'other' });
    expect(rankExamples([a, b], null, 0).map((m) => m.id)).toEqual(['B', 'A']);
    expect(rankExamples([a, b], 'price_question', 0).map((m) => m.id)).toEqual(['A', 'B']); // +0.05
  });
});
