import { createHash } from 'node:crypto';
import { env } from '../config/env';

/**
 * Tiny in-process embedding cache: bounded, TTL-expiring, insertion-order LRU.
 *
 * Purpose: the same query text is frequently embedded more than once — the two
 * retrieval passes for one reply (before the embed-once refactor), popular
 * client questions across chats, and reindex re-runs of unchanged content. This
 * avoids the repeat network round-trips and cost.
 *
 * Only successful vectors are cached (never `null`), so a transient embed
 * failure is retried next time. Keys are a hash of the *exact string sent to the
 * API*, namespaced by model, so a model switch never returns a stale vector.
 * Time is injectable (`nowMs`) purely to keep the unit tests deterministic.
 */
interface Entry {
  value: number[];
  expiresAt: number;
}

const store = new Map<string, Entry>();

function ttlMs(): number {
  return env.EMBED_CACHE_TTL_MINUTES * 60_000;
}

export function embeddingCacheKey(model: string, embeddedInput: string): string {
  const digest = createHash('sha256').update(embeddedInput).digest('hex');
  return `${model}:${digest}`;
}

export function getCachedEmbedding(
  model: string,
  embeddedInput: string,
  nowMs: number = Date.now(),
): number[] | undefined {
  if (env.EMBED_CACHE_MAX <= 0) return undefined;
  const key = embeddingCacheKey(model, embeddedInput);
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= nowMs) {
    store.delete(key);
    return undefined;
  }
  // Refresh recency: re-insert so this key is the most-recently-used.
  store.delete(key);
  store.set(key, entry);
  return entry.value;
}

export function setCachedEmbedding(
  model: string,
  embeddedInput: string,
  value: number[],
  nowMs: number = Date.now(),
): void {
  const max = env.EMBED_CACHE_MAX;
  if (max <= 0 || value.length === 0) return;
  const key = embeddingCacheKey(model, embeddedInput);
  store.delete(key);
  store.set(key, { value, expiresAt: nowMs + ttlMs() });
  // Evict oldest entries (front of the Map) until within bounds.
  while (store.size > max) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/** Test/maintenance helper: drop everything. */
export function clearEmbeddingCache(): void {
  store.clear();
}

export function embeddingCacheSize(): number {
  return store.size;
}
