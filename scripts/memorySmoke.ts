/**
 * Smoke-test style-memory retrieval: show the similar past the owner examples and
 * style chunks a query would pull. Works regardless of STYLE_MEMORY_ENABLED
 * (it queries the store directly) — useful to confirm imports landed.
 *
 * Usage:
 *   npm run memory:smoke -- --query "нужен лендинг для психолога"
 *   npm run memory:smoke -- --query "сколько стоит сайт" --intent price_question --limit 5
 */
import { isEmbeddingConfigured } from '../src/config/env';
import { searchSimilarExamples } from '../src/style-memory/conversationExampleService';
import { searchRelevantStyle } from '../src/style-memory/styleMemoryService';
import { prisma } from '../src/db/prisma';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function truncate(value: string, max = 160): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

async function main(): Promise<void> {
  const query = arg('query');
  if (!query) throw new Error('--query "..." is required');
  const intent = arg('intent') ?? null;
  const limit = Number(arg('limit') ?? '5');

  console.log(`query: ${JSON.stringify(query)}${intent ? ` | intent: ${intent}` : ''}`);
  console.log(
    `embeddings configured: ${isEmbeddingConfigured()} (false → TS keyword/cosine fallback)`,
  );

  const [examples, styleChunks] = await Promise.all([
    searchSimilarExamples(query, intent, limit),
    searchRelevantStyle(query, [], limit),
  ]);

  console.log(`\n=== similar "client → the owner" examples (${examples.length}) ===`);
  if (examples.length === 0) {
    console.log('0 examples — did you run import --commit and memory:reindex? Check OWNER_ALIASES.');
  }
  examples.forEach((example, i) => {
    console.log(`\n#${i + 1}  score=${example.score.toFixed(3)}  intent=${example.userIntent ?? '-'}`);
    console.log(`  client: ${truncate(example.userMessage)}`);
    console.log(`  the owner:  ${truncate(example.ownerReply)}`);
  });

  console.log(`\n=== style chunks (${styleChunks.length}) ===`);
  styleChunks.forEach((chunk, i) => {
    console.log(`#${i + 1}  [${chunk.type}] score=${chunk.score.toFixed(3)}  ${truncate(chunk.content, 100)}`);
  });

  const topScore = examples[0]?.score ?? 0;
  console.log(
    `\nstyleMemory.summary: examplesFound=${examples.length} topScore=${topScore.toFixed(3)} styleChunksFound=${styleChunks.length}`,
  );
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (/connect|ECONNREFUSED|database|P1001|P1012/i.test(message)) {
      console.error(`DB not reachable: ${message}\nStart it: docker compose up -d && npm run prisma:deploy`);
    } else {
      console.error(message);
    }
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
