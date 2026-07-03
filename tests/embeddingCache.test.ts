import { afterEach, describe, expect, it } from 'vitest';
import {
  clearEmbeddingCache,
  embeddingCacheSize,
  getCachedEmbedding,
  setCachedEmbedding,
} from '../src/style-memory/embeddingCache';
import { env } from '../src/config/env';

const MODEL = 'test-model';

afterEach(() => clearEmbeddingCache());

describe('embeddingCache', () => {
  it('stores and returns a vector, namespaced by model', () => {
    setCachedEmbedding(MODEL, 'привет', [1, 2, 3]);
    expect(getCachedEmbedding(MODEL, 'привет')).toEqual([1, 2, 3]);
    expect(getCachedEmbedding('other-model', 'привет')).toBeUndefined();
    expect(getCachedEmbedding(MODEL, 'other text')).toBeUndefined();
  });

  it('expires entries after the TTL', () => {
    const ttlMs = env.EMBED_CACHE_TTL_MINUTES * 60_000;
    setCachedEmbedding(MODEL, 'q', [1], 0);
    expect(getCachedEmbedding(MODEL, 'q', ttlMs - 1)).toEqual([1]);
    expect(getCachedEmbedding(MODEL, 'q', ttlMs + 1)).toBeUndefined();
  });

  it('never caches empty vectors', () => {
    setCachedEmbedding(MODEL, 'q', []);
    expect(getCachedEmbedding(MODEL, 'q')).toBeUndefined();
  });

  it('evicts the least-recently-used entry when over capacity', () => {
    const max = env.EMBED_CACHE_MAX;
    for (let i = 0; i < max; i += 1) setCachedEmbedding(MODEL, `k${i}`, [i]);
    // Touch k0 so it becomes most-recently-used; k1 is now the oldest.
    expect(getCachedEmbedding(MODEL, 'k0')).toEqual([0]);
    setCachedEmbedding(MODEL, 'overflow', [42]);

    expect(embeddingCacheSize()).toBe(max);
    expect(getCachedEmbedding(MODEL, 'k1')).toBeUndefined(); // evicted
    expect(getCachedEmbedding(MODEL, 'k0')).toEqual([0]); // survived (refreshed)
    expect(getCachedEmbedding(MODEL, 'overflow')).toEqual([42]);
  });
});
