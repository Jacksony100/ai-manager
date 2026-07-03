/**
 * Seed the active Demo sales/portfolio memory from a curated Markdown file.
 *
 * Usage:
 *   npm run memory:seed-demo -- --input "C:/Users/89299/Downloads/04_CUSTOMER_DEMO_SCOPE_AI_manager_portfolio_urgent.md"
 *   npm run memory:seed-demo -- --input "C:/path/seed.md" --commit
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { env } from '../src/config/env';

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = env.DATABASE_URL;
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[key] = argv[(i += 1)];
    } else {
      args[key] = true;
    }
  }
  return args;
}

async function main(): Promise<void> {
  const { buildDemoMemorySeedPlan, seedDemoMemory } = await import('../src/memory/aiMemorySeed');
  const args = parseArgs(process.argv.slice(2));
  const input = typeof args.input === 'string' ? args.input : '';
  if (!input) {
    throw new Error('--input <seed-markdown-path> is required');
  }

  const markdown = readFileSync(path.resolve(input), 'utf8');
  const plan = buildDemoMemorySeedPlan(markdown);

  console.log('Demo AI memory seed');
  console.log('=======================');
  console.log(`Input: ${path.resolve(input)}`);
  console.log(`Documents: ${plan.documents.map((d) => `${d.namespace}:${d.title}`).join(' | ')}`);
  console.log(`Style chunks: ${plan.styleChunks.map((c) => `${c.type}:${c.title}`).join(' | ')}`);

  if (!args.commit) {
    console.log('\n[dry-run] DB не изменена. Добавь --commit, чтобы записать seed.');
    return;
  }

  const result = await seedDemoMemory(markdown, {
    disableOldTelegramKb: args['keep-old-kb'] !== true,
  });
  console.log('\n[commit] memory seed записан');
  console.log(`documents=${result.documents}`);
  console.log(`chunksWritten=${result.chunksWritten}`);
  console.log(`chunksDeleted=${result.chunksDeleted}`);
  console.log(`styleChunksInserted=${result.styleChunksInserted}`);
  console.log(`styleChunksDeleted=${result.styleChunksDeleted}`);
  console.log(`disabledOldKb=${result.disabledOldKb}`);
  console.log('Если embeddings настроены, запусти npm run memory:reindex для векторного поиска по новым chunks.');
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    const { prisma } = await import('../src/db/prisma');
    await prisma.$disconnect();
  });
