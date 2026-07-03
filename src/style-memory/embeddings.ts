import { env, isEmbeddingConfigured } from '../config/env';
import { logger } from '../utils/logger';
import { llmEmbeddings } from '../agent/llm';
import { getCachedEmbedding, setCachedEmbedding } from './embeddingCache';

const MAX_INPUT_CHARS = 8000;

/** The exact string sent to the embeddings API for a given input (also the cache key basis). */
function toEmbeddingInput(text: string): string {
  return text.slice(0, MAX_INPUT_CHARS);
}

/**
 * Embed a batch of texts via the OpenAI-compatible /embeddings endpoint.
 * Returns null entries (and degrades to all-null) when embeddings are not
 * configured or the request fails — callers fall back to keyword retrieval.
 *
 * Empty/whitespace inputs short-circuit to null (never embedded). Results are
 * served from and stored in an in-process cache, so only cache misses hit the
 * network and identical repeated queries cost one call.
 */
export async function embedBatch(texts: string[]): Promise<Array<number[] | null>> {
  if (texts.length === 0) return [];
  if (!isEmbeddingConfigured()) return texts.map(() => null);

  const results: Array<number[] | null> = new Array(texts.length).fill(null);
  const misses: Array<{ index: number; input: string }> = [];

  texts.forEach((text, index) => {
    if (!text.trim()) return; // leave null: zero-information vector, never embed
    const input = toEmbeddingInput(text);
    const cached = getCachedEmbedding(env.EMBEDDING_MODEL, input);
    if (cached) {
      results[index] = cached;
    } else {
      misses.push({ index, input });
    }
  });

  if (misses.length === 0) return results;

  try {
    const embeddings = await llmEmbeddings(misses.map((miss) => miss.input));
    misses.forEach((miss, i) => {
      const embedding = embeddings[i];
      if (Array.isArray(embedding)) {
        results[miss.index] = embedding;
        setCachedEmbedding(env.EMBEDDING_MODEL, miss.input, embedding);
      }
    });
    return results;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'embedBatch failed');
    // Return whatever the cache already supplied; misses stay null so callers
    // degrade to keyword retrieval instead of throwing.
    return results;
  }
}

export async function embedText(text: string): Promise<number[] | null> {
  const [embedding] = await embedBatch([text]);
  return embedding ?? null;
}
