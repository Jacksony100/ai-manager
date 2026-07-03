import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { embedText } from './embeddings';
import { pgvectorAvailable, rankByCosine, toVectorLiteral } from './vectorStore';

export interface ExampleMatch {
  id: string;
  userMessage: string;
  ownerReply: string;
  userIntent: string | null;
  qualityScore: number;
  score: number;
}

interface ConversationExampleRow {
  id: string;
  userMessage: string;
  ownerReply: string;
  userIntent: string | null;
  embedding: number[];
  qualityScore?: number;
}

async function searchByPgvector(literal: string, limit: number): Promise<ExampleMatch[]> {
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      userMessage: string;
      ownerReply: string;
      userIntent: string | null;
      qualityScore: number;
      score: number;
    }>
  >(
    `SELECT id, "userMessage", "ownerReply", "userIntent", "qualityScore",
            1 - (('[' || array_to_string(embedding, ',') || ']')::vector <=> $1::vector) AS score
       FROM "ConversationExample"
      WHERE action = 'keep'
        AND array_length(embedding, 1) = $3
      ORDER BY ('[' || array_to_string(embedding, ',') || ']')::vector <=> $1::vector
      LIMIT $2`,
    literal,
    limit,
    env.EMBEDDING_DIM,
  );
  return rows.map((row) => ({ ...row, qualityScore: Number(row.qualityScore ?? 0), score: Number(row.score) }));
}

/**
 * Re-rank example matches by a composite of embedding similarity, an intent
 * match nudge, and the example's stored qualityScore. Pure so it can be unit
 * tested; `qualityWeight` and the intent boost never let a below-threshold
 * example in (filtering by cosine score happens before this), they only reorder
 * the already-relevant set so a high-quality reply outranks a marginally more
 * similar throwaway one.
 */
export function rankExamples(
  matches: ExampleMatch[],
  intent: string | null,
  qualityWeight = env.STYLE_MEMORY_QUALITY_WEIGHT,
): ExampleMatch[] {
  return [...matches]
    .map((match) => {
      const intentBoost = intent && match.userIntent === intent ? 0.05 : 0;
      const qualityBoost = qualityWeight * (match.qualityScore ?? 0);
      return { match, rank: match.score + intentBoost + qualityBoost };
    })
    .sort((a, b) => b.rank - a.rank)
    .map((entry) => entry.match);
}

/**
 * Find prior "client → the owner" pairs most similar to the incoming message.
 * Intent + qualityScore are used as a soft re-rank, not a hard filter.
 *
 * `precomputedEmbedding` lets the caller embed the query once and reuse it for
 * both this and the style-chunk search (see contextBuilder). Passing `null`
 * explicitly forces the no-embedding fallback; omitting it embeds internally.
 */
export async function searchSimilarExamples(
  userMessage: string,
  intent: string | null,
  limit = env.STYLE_MEMORY_TOP_K,
  precomputedEmbedding?: number[] | null,
): Promise<ExampleMatch[]> {
  const minScore = env.STYLE_MEMORY_MIN_SCORE;
  const queryEmbedding =
    precomputedEmbedding !== undefined ? precomputedEmbedding : await embedText(userMessage);

  if (queryEmbedding) {
    try {
      if (await pgvectorAvailable()) {
        const matches = await searchByPgvector(toVectorLiteral(queryEmbedding), limit * 2);
        return rankExamples(matches.filter((match) => match.score >= minScore), intent).slice(0, limit);
      }
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : error }, 'pgvector example search failed');
    }

    const candidates = (await prisma.conversationExample.findMany({
      where: { action: 'keep' },
      take: env.STYLE_MEMORY_MAX_CANDIDATES,
      orderBy: { qualityScore: 'desc' },
    })) as ConversationExampleRow[];
    const ranked = rankByCosine<ConversationExampleRow>(
      queryEmbedding,
      candidates
        .filter((example: ConversationExampleRow) => example.embedding.length > 0)
        .map((example: ConversationExampleRow) => ({ item: example, embedding: example.embedding })),
      limit * 2,
      minScore,
    );
    const matches = ranked.map(({ item, score }) => ({
      id: item.id,
      userMessage: item.userMessage,
      ownerReply: item.ownerReply,
      userIntent: item.userIntent,
      qualityScore: item.qualityScore ?? 0,
      score,
    }));
    return rankExamples(matches, intent).slice(0, limit);
  }

  // No embeddings: fall back to intent match + quality order.
  const candidates = (await prisma.conversationExample.findMany({
    where: { action: 'keep', ...(intent ? { userIntent: intent } : {}) },
    orderBy: { qualityScore: 'desc' },
    take: limit,
  })) as ConversationExampleRow[];
  return candidates.map((example: ConversationExampleRow) => ({
    id: example.id,
    userMessage: example.userMessage,
    ownerReply: example.ownerReply,
    userIntent: example.userIntent,
    qualityScore: example.qualityScore ?? 0,
    score: 0,
  }));
}
