import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { embedBatch } from './embeddings';

const BATCH_SIZE = 64;

interface ExampleReindexRow {
  id: string;
  userMessage: string;
  ownerReply: string;
}

interface StyleChunkReindexRow {
  id: string;
  content: string;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** (Re)compute embeddings for all conversation examples missing them. */
export async function reindexExamples(force = false): Promise<number> {
  const examples = (await prisma.conversationExample.findMany({
    where: force ? {} : { embedding: { equals: [] } },
    select: { id: true, userMessage: true, ownerReply: true },
  })) as ExampleReindexRow[];

  let updated = 0;
  for (const group of chunk(examples, BATCH_SIZE)) {
    const embeddings = await embedBatch(group.map((e: ExampleReindexRow) => `${e.userMessage}\n${e.ownerReply}`));
    for (let i = 0; i < group.length; i += 1) {
      const embedding = embeddings[i];
      if (!embedding) continue;
      await prisma.conversationExample.update({
        where: { id: group[i].id },
        data: { embedding, embeddingModel: env.EMBEDDING_MODEL, embeddingDim: embedding.length },
      });
      updated += 1;
    }
  }
  return updated;
}

/** (Re)compute embeddings for all style chunks missing them. */
export async function reindexStyleChunks(force = false): Promise<number> {
  const chunks = (await prisma.styleChunk.findMany({
    where: force ? {} : { embedding: { equals: [] } },
    select: { id: true, content: true },
  })) as StyleChunkReindexRow[];

  let updated = 0;
  for (const group of chunk(chunks, BATCH_SIZE)) {
    const embeddings = await embedBatch(group.map((c: StyleChunkReindexRow) => c.content));
    for (let i = 0; i < group.length; i += 1) {
      const embedding = embeddings[i];
      if (!embedding) continue;
      await prisma.styleChunk.update({
        where: { id: group[i].id },
        data: { embedding, embeddingModel: env.EMBEDDING_MODEL, embeddingDim: embedding.length },
      });
      updated += 1;
    }
  }
  return updated;
}

export async function reindexAll(force = false): Promise<{ examples: number; chunks: number }> {
  const examples = await reindexExamples(force);
  const chunks = await reindexStyleChunks(force);
  logger.info({ examples, chunks }, 'style memory reindex complete');
  return { examples, chunks };
}
