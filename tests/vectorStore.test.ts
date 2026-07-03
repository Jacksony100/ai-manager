import { describe, expect, it } from 'vitest';
import { cosineSimilarity, rankByCosine, toVectorLiteral } from '../src/style-memory/vectorStore';

describe('vectorStore', () => {
  it('computes cosine similarity', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 2, 3], [])).toBe(0);
  });

  it('ranks, filters by minScore and limits', () => {
    const ranked = rankByCosine(
      [1, 0],
      [
        { item: 'same', embedding: [1, 0] },
        { item: 'orth', embedding: [0, 1] },
        { item: 'near', embedding: [0.9, 0.1] },
      ],
      2,
      0.5,
    );
    expect(ranked).toHaveLength(2);
    expect(ranked[0].item).toBe('same');
    expect(ranked.map((r) => r.item)).not.toContain('orth');
  });

  it('builds a safe pgvector literal', () => {
    expect(toVectorLiteral([0.1, 0.2, 0.3])).toBe('[0.1,0.2,0.3]');
    expect(toVectorLiteral([Number.NaN, 1])).toBe('[0,1]');
  });

  it('skips candidates whose dimension differs from the query', () => {
    const ranked = rankByCosine(
      [1, 0, 0],
      [
        { item: 'ok', embedding: [1, 0, 0] },
        { item: 'wrongdim', embedding: [1, 0] }, // model drift: old 2-dim row
      ],
      5,
      0.5,
    );
    expect(ranked.map((r) => r.item)).toEqual(['ok']);
  });
});
