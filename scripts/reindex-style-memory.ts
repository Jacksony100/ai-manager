/**
 * Recompute embeddings for conversation examples and style chunks.
 *
 * Usage:
 *   npm run memory:reindex            # only rows missing an embedding
 *   npm run memory:reindex -- --force # re-embed everything
 */
import { isEmbeddingConfigured } from '../src/config/env';
import { reindexAll } from '../src/style-memory/reindex';
import { prisma } from '../src/db/prisma';

async function main(): Promise<void> {
  if (!isEmbeddingConfigured()) {
    console.warn('Embeddings are not configured (OPENAI_API_KEY / EMBEDDING_MODEL). Nothing to index.');
    return;
  }
  const force = process.argv.includes('--force');
  const result = await reindexAll(force);
  console.log(`Reindex complete: examples=${result.examples}, chunks=${result.chunks} (force=${force})`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
