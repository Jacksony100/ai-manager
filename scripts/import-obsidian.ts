/**
 * Import an Obsidian vault (folder of .md notes) into the style-memory store as
 * retrievable StyleChunk rows, so the agent can pull your knowledge base /
 * playbook / service & objection notes into replies.
 *
 * Usage:
 *   npm run import:obsidian -- --input "C:/path/to/Vault" --dry-run
 *   npm run import:obsidian -- --input "C:/path/to/Vault" --commit
 *
 * Flags:
 *   --input <dir>          path to the Obsidian vault (required)
 *   --commit | --dry-run   write to DB, or just report (default: dry-run)
 *   --type <t>             default chunk type when a note has no `type:` in
 *                          frontmatter: rule|service|objection|phrase|example|playbook (default rule)
 *   --require-flag <name>  only import notes whose frontmatter <name> is truthy
 *                          (e.g. --require-flag memory  → only notes with `memory: true`)
 *   --exclude <substr>     skip notes whose relative path contains <substr>
 *   --redact-level <l>     low|medium|high (default: IMPORT_REDACT_LEVEL)
 *   --max-chars <n>        max characters per chunk before sub-splitting (default 1500)
 *
 * `--commit` is a FULL RE-SYNC of the `obsidian:` namespace: it deletes every
 * previously imported Obsidian chunk and re-inserts the current vault.
 */
import { env, isEmbeddingConfigured } from '../src/config/env';
import { analyzeObsidianVault, commitObsidianChunks } from '../src/ingestion/obsidianImporter';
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

function topEntries(counts: Record<string, number>): string {
  const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return rows.length ? rows.map(([key, count]) => `${key}=${count}`).join(', ') : '—';
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const input = typeof args.input === 'string' ? args.input : typeof args.vault === 'string' ? args.vault : '';
  if (!input) throw new Error('--input <path-to-vault> is required');

  const redactLevel = (typeof args['redact-level'] === 'string'
    ? args['redact-level']
    : env.IMPORT_REDACT_LEVEL) as RedactLevel;

  const analysis = analyzeObsidianVault({
    vaultPath: input,
    redactLevel,
    defaultType: typeof args.type === 'string' ? args.type : 'rule',
    requireFlag: typeof args['require-flag'] === 'string' ? args['require-flag'] : undefined,
    excludePath: typeof args.exclude === 'string' ? args.exclude : undefined,
    maxChars: typeof args['max-chars'] === 'string' ? Number(args['max-chars']) : undefined,
  });

  const { stats } = analysis;
  console.log('Obsidian import');
  console.log('===============');
  console.log(`Vault: ${input}`);
  console.log(`Redaction level: ${redactLevel}`);
  console.log(`Файлов найдено: ${stats.filesScanned}`);
  console.log(`Импортировано заметок: ${stats.filesImported} (пропущено: ${stats.filesSkipped})`);
  console.log(`Чанков: ${stats.chunks}`);
  console.log(`Типы чанков: ${topEntries(stats.chunksByType)}`);
  console.log(`Redaction findings: ${stats.redactionFindings} (${topEntries(stats.findingsByType)})`);
  console.log(`Примеры заголовков: ${stats.sampleTitles.join(' | ') || '—'}`);

  if (!args.commit) {
    console.log('\n[dry-run] ничего не записано. Добавь --commit для записи (это ПОЛНАЯ пересинхронизация obsidian-памяти).');
    return;
  }

  const result = await commitObsidianChunks(analysis);
  console.log(
    `\n[commit] удалено старых obsidian-чанков=${result.deleted}, добавлено=${result.inserted}, findings=${result.redactionFindings}`,
  );

  if (isEmbeddingConfigured()) {
    const reindexed = await reindexAll();
    console.log(`[reindex] examples=${reindexed.examples} chunks=${reindexed.chunks}`);
  } else {
    console.log('[reindex] embeddings не настроены — запусти npm run memory:reindex позже');
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
