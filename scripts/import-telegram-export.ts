/**
 * Import a Telegram export into the style-memory store.
 *
 * Usage:
 *   npm run import:telegram -- --input ./data/imports/raw/telegram/result.json --owner "менеджер" --dry-run
 *   npm run import:telegram -- --input ./data/imports/raw/telegram/result.json --owner "менеджер" --commit
 *
 * Flags: --input <path> --owner <name> --commit --dry-run --limit <n>
 *        --since <YYYY-MM-DD> --chat-filter <text> --exclude-chat <text>
 *        --redact-level <low|medium|high>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { env, isEmbeddingConfigured, ownerAliases } from '../src/config/env';
import { analyzeImport, commitImport, type ImportOptions } from '../src/ingestion/importer';
import { buildImportReport } from '../src/ingestion/report';
import type { RedactLevel } from '../src/ingestion/redaction';
import { reindexAll } from '../src/style-memory/reindex';
import { prisma } from '../src/db/prisma';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const eq = key.indexOf('=');
    if (eq >= 0) {
      args[key.slice(0, eq)] = key.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[key] = argv[(i += 1)];
    } else {
      args[key] = true;
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const input = typeof args.input === 'string' ? args.input : '';
  if (!input) throw new Error('--input <path> is required');

  const aliases = [...ownerAliases()];
  if (typeof args.owner === 'string') aliases.push(args.owner);

  const level = (typeof args['redact-level'] === 'string' ? args['redact-level'] : env.IMPORT_REDACT_LEVEL) as RedactLevel;

  const options: ImportOptions = {
    inputPath: input,
    ownerAliases: aliases,
    redactLevel: level,
    limit: typeof args.limit === 'string' ? Number(args.limit) : undefined,
    since: typeof args.since === 'string' ? new Date(args.since) : undefined,
    chatFilter: typeof args['chat-filter'] === 'string' ? args['chat-filter'] : undefined,
    excludeChat: typeof args['exclude-chat'] === 'string' ? args['exclude-chat'] : undefined,
  };

  const analysis = analyzeImport(options);
  const dateLabel = new Date().toISOString().slice(0, 10);
  const report = buildImportReport(analysis, dateLabel);

  const reportsDir = path.resolve('data/imports/reports');
  mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, `import-report-${dateLabel}.md`);
  writeFileSync(reportPath, report, 'utf8');

  console.log(report);
  console.log(`\nОтчёт сохранён: ${reportPath}`);

  if (args.commit) {
    const result = await commitImport(analysis);
    console.log(
      `\n[commit] chats=${result.importedChats} messages=${result.importedMessages} ` +
        `examples=${result.conversationExamples} findings=${result.redactionFindings}`,
    );
    if (isEmbeddingConfigured()) {
      const reindexed = await reindexAll();
      console.log(`[reindex] examples=${reindexed.examples} chunks=${reindexed.chunks}`);
    } else {
      console.log('[reindex] embeddings not configured — run npm run memory:reindex later');
    }
  } else {
    console.log('\n[dry-run] ничего не записано в БД. Добавь --commit для записи.');
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
