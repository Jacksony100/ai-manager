/**
 * Export conversation examples to a CSV for manual review, or apply a reviewed
 * CSV back to the database.
 *
 * Usage:
 *   npm run review:examples                 # export data/imports/reports/examples-review.csv
 *   npm run review:examples -- --apply data/imports/reports/examples-review.csv
 *
 * CSV columns: id, userMessage, ownerReply, tags, qualityScore, action
 * Edit the `action` column to keep / delete / edit / needs_review, then --apply.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { prisma } from '../src/db/prisma';

const VALID_ACTIONS = new Set(['keep', 'delete', 'edit', 'needs_review']);
const HEADER = ['id', 'userMessage', 'ownerReply', 'tags', 'qualityScore', 'action'];

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

async function exportCsv(): Promise<void> {
  const examples = await prisma.conversationExample.findMany({ orderBy: { qualityScore: 'desc' } });
  const rows = examples.map((example) =>
    [
      example.id,
      csvCell(example.userMessage),
      csvCell(example.ownerReply),
      csvCell(example.tags.join('|')),
      example.qualityScore.toFixed(2),
      example.action,
    ].join(','),
  );

  const outDir = path.resolve('data/imports/reports');
  mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'examples-review.csv');
  writeFileSync(outPath, [HEADER.join(','), ...rows].join('\n'), 'utf8');
  console.log(`Экспортировано ${examples.length} примеров: ${outPath}`);
}

async function applyCsv(file: string): Promise<void> {
  const content = readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/).filter((line) => line.trim());
  let updated = 0;
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const id = cells[0]?.trim();
    const action = cells[5]?.trim();
    if (!id || !action || !VALID_ACTIONS.has(action)) continue;
    await prisma.conversationExample.update({ where: { id }, data: { action } }).catch(() => undefined);
    updated += 1;
  }
  console.log(`Применено действий: ${updated} (из ${file})`);
}

async function main(): Promise<void> {
  const applyIndex = process.argv.indexOf('--apply');
  if (applyIndex >= 0) {
    const file = process.argv[applyIndex + 1];
    if (!file) throw new Error('--apply requires a CSV path');
    await applyCsv(file);
  } else {
    await exportCsv();
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
