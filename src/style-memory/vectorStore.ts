import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

export interface Scored<T> {
  item: T;
  score: number;
}

/** Cosine similarity of two equal-length vectors. Returns 0 for bad input. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

let lastDimWarnAt = 0;

/**
 * Rank candidate rows by cosine similarity to the query embedding.
 *
 * Candidates whose dimension differs from the query are skipped (not scored 0)
 * and counted: after an embedding-model change, old-dimension rows would
 * otherwise silently score 0 and vanish with no signal. A throttled warning
 * surfaces that drift so it can be reindexed.
 */
export function rankByCosine<T>(
  query: number[],
  rows: Array<{ item: T; embedding: number[] }>,
  limit: number,
  minScore: number,
): Array<Scored<T>> {
  const queryDim = query.length;
  let skippedDim = 0;
  const scored: Array<Scored<T>> = [];

  for (const { item, embedding } of rows) {
    if (queryDim > 0 && embedding.length > 0 && embedding.length !== queryDim) {
      skippedDim += 1;
      continue;
    }
    const score = cosineSimilarity(query, embedding);
    if (score >= minScore) scored.push({ item, score });
  }

  if (skippedDim > 0) {
    const now = Date.now();
    if (now - lastDimWarnAt > 60_000) {
      lastDimWarnAt = now;
      logger.warn(
        { skipped: skippedDim, queryDim },
        'rankByCosine skipped embeddings with mismatched dimension (embedding-model drift? run memory:reindex --force)',
      );
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

let pgvectorCache: boolean | null = null;
let pgvectorCheckedAt = 0;
// A negative result is re-validated after this window so installing the
// extension on a running process is picked up without a restart. A positive
// result is cached for the process lifetime (the extension is never removed).
const PGVECTOR_RECHECK_MS = 5 * 60_000;

/** Detect (and cache) whether the `vector` extension is installed. */
export async function pgvectorAvailable(nowMs: number = Date.now()): Promise<boolean> {
  if (pgvectorCache === true) return true;
  if (pgvectorCache === false && nowMs - pgvectorCheckedAt < PGVECTOR_RECHECK_MS) return false;
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ exists: boolean }>>(
      "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS exists",
    );
    pgvectorCache = Boolean(rows[0]?.exists);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'pgvector detection failed');
    pgvectorCache = false;
  }
  pgvectorCheckedAt = nowMs;
  return pgvectorCache;
}

/** Build a safe pgvector literal from a numeric embedding (numbers only). */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.map((value) => (Number.isFinite(value) ? value : 0)).join(',')}]`;
}

export function resetPgvectorCache(): void {
  pgvectorCache = null;
  pgvectorCheckedAt = 0;
}
