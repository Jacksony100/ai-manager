import type { StyleChunk } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { embedBatch, embedText } from './embeddings';
import { pgvectorAvailable, rankByCosine, toVectorLiteral } from './vectorStore';

export interface StyleChunkInput {
  type: string;
  content: string;
  title?: string | null;
  tags?: string[];
  source?: string | null;
  score?: number;
}

const RETRIEVABLE_TYPES = ['phrase', 'example', 'rule', 'objection', 'service'];

export interface StyleMatch {
  id: string;
  type: string;
  title: string | null;
  content: string;
  score: number;
}

interface StyleChunkRow {
  id: string;
  type: string;
  title: string | null;
  content: string;
  tags: string[];
  score: number;
  embedding: number[];
}

async function insertChunk(input: StyleChunkInput, embedding: number[] | null): Promise<StyleChunk> {
  return prisma.styleChunk.create({
    data: {
      type: input.type,
      title: input.title ?? null,
      content: input.content,
      tags: input.tags ?? [],
      source: input.source ?? null,
      score: input.score ?? 0,
      embedding: embedding ?? [],
      embeddingModel: embedding ? env.EMBEDDING_MODEL : null,
      embeddingDim: embedding ? embedding.length : null,
    },
  });
}

export async function upsertStyleChunk(input: StyleChunkInput): Promise<StyleChunk> {
  const embedding = await embedText(input.content);
  return insertChunk(input, embedding);
}

/** Refresh a generated set of chunks: drop the prior (source, type) batch, re-insert. */
export async function replaceStyleChunks(
  source: string,
  type: string,
  inputs: StyleChunkInput[],
): Promise<number> {
  await prisma.styleChunk.deleteMany({ where: { source, type } });
  if (inputs.length === 0) return 0;
  const embeddings = await embedBatch(inputs.map((input) => input.content));
  for (let i = 0; i < inputs.length; i += 1) {
    await insertChunk({ ...inputs[i], source, type }, embeddings[i]);
  }
  return inputs.length;
}

async function searchByPgvector(literal: string, limit: number): Promise<StyleMatch[]> {
  const rows = await prisma.$queryRawUnsafe<
    Array<{ id: string; type: string; title: string | null; content: string; score: number }>
  >(
    `SELECT id, type, title, content,
            1 - (('[' || array_to_string(embedding, ',') || ']')::vector <=> $1::vector) AS score
       FROM "StyleChunk"
      WHERE type = ANY($2) AND array_length(embedding, 1) = $4
      ORDER BY ('[' || array_to_string(embedding, ',') || ']')::vector <=> $1::vector
      LIMIT $3`,
    literal,
    RETRIEVABLE_TYPES,
    limit,
    env.EMBEDDING_DIM,
  );
  return rows.map((row) => ({ ...row, score: Number(row.score) }));
}

/**
 * Retrieve the most relevant style chunks for a query. Uses pgvector when
 * available, otherwise cosine similarity in TS, and finally a tag/keyword
 * fallback when no embeddings exist.
 */
export async function searchRelevantStyle(
  query: string,
  tags: string[],
  limit = env.STYLE_MEMORY_TOP_K,
  precomputedEmbedding?: number[] | null,
): Promise<StyleMatch[]> {
  const minScore = env.STYLE_MEMORY_MIN_SCORE;
  const queryEmbedding =
    precomputedEmbedding !== undefined ? precomputedEmbedding : await embedText(query);

  if (queryEmbedding) {
    try {
      if (await pgvectorAvailable()) {
        const matches = await searchByPgvector(toVectorLiteral(queryEmbedding), limit);
        return matches.filter((match) => match.score >= minScore);
      }
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : error }, 'pgvector style search failed');
    }

    const candidates = (await prisma.styleChunk.findMany({
      where: { type: { in: RETRIEVABLE_TYPES } },
      orderBy: { score: 'desc' },
      take: env.STYLE_MEMORY_MAX_CANDIDATES,
    })) as StyleChunkRow[];
    const ranked = rankByCosine<StyleChunkRow>(
      queryEmbedding,
      candidates
        .filter((chunk: StyleChunkRow) => chunk.embedding.length > 0)
        .map((chunk: StyleChunkRow) => ({ item: chunk, embedding: chunk.embedding })),
      limit,
      minScore,
    );
    return ranked.map(({ item, score }) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      content: item.content,
      score,
    }));
  }

  // No embeddings available: fall back to tag overlap + recency.
  const candidates = (await prisma.styleChunk.findMany({
    where: {
      type: { in: RETRIEVABLE_TYPES },
      ...(tags.length > 0 ? { tags: { hasSome: tags } } : {}),
    },
    orderBy: { score: 'desc' },
    take: limit,
  })) as StyleChunkRow[];
  return candidates.map((chunk: StyleChunkRow) => ({
    id: chunk.id,
    type: chunk.type,
    title: chunk.title,
    content: chunk.content,
    score: 0,
  }));
}
