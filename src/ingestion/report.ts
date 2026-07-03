import type { ExamplePair } from './pairing';
import type { ImportAnalysis, ImportStats } from './importer';

function topEntries(counts: Record<string, number>, limit: number): Array<[string, number]> {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

function truncate(value: string, max = 160): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** Build the human-readable import report (spec §6). */
export function buildImportReport(analysis: ImportAnalysis, dateLabel: string): string {
  const { stats } = analysis;
  const lines: string[] = [
    `# Import report — ${dateLabel}`,
    '',
    `- Источник: \`${analysis.inputPath}\` (${analysis.source})`,
    `- Redaction level: **${analysis.redactLevel}**`,
    '',
    '## Сводка',
    '',
    `- Чатов найдено: **${stats.chats}**`,
    `- Сообщений обработано: **${stats.messages}**`,
    `- Сообщений менеджера (owner): **${stats.ownerMessages}**`,
    `- Сообщений клиентов (contact): **${stats.contactMessages}**`,
    `- Пар «клиент → менеджер»: **${stats.pairs}** (keep: ${stats.keepPairs}, needs_review: ${stats.needsReviewPairs})`,
    `- Удалено/пропущено сообщений (фильтры): **${stats.droppedMessages}**`,
    `- Redaction findings: **${stats.redactionFindings}**`,
    '',
    '## Redaction по типам',
    '',
  ];

  const findingRows = topEntries(stats.findingsByType, 20);
  if (findingRows.length === 0) {
    lines.push('_не найдено_');
  } else {
    for (const [type, count] of findingRows) lines.push(`- ${type}: ${count}`);
  }

  lines.push('', '## Топ-20 тегов', '');
  const tagRows = topEntries(stats.tagCounts, 20);
  if (tagRows.length === 0) {
    lines.push('_нет тегов_');
  } else {
    for (const [tag, count] of tagRows) lines.push(`- ${tag}: ${count}`);
  }

  lines.push('', '## Примеры хороших пар', '');
  if (stats.sampleGoodPairs.length === 0) {
    lines.push('_нет подходящих пар_');
  } else {
    stats.sampleGoodPairs.forEach((pair, index) => {
      lines.push(
        `### Пример ${index + 1} (quality ${pair.qualityScore}, tags: ${pair.tags.join(', ') || '—'})`,
        '',
        `**Клиент:** ${truncate(pair.userMessage, 300)}`,
        '',
        `**менеджер:** ${truncate(pair.ownerReply, 300)}`,
        '',
      );
    });
  }

  return lines.join('\n');
}

/** CSV for manual dataset review (spec §13). */
export function buildExamplesCsv(pairs: ExamplePair[]): string {
  const header = ['id', 'userMessage', 'ownerReply', 'tags', 'qualityScore', 'action'];
  const rows = pairs.map((pair, index) =>
    [
      String(index + 1),
      csvCell(pair.userMessage),
      csvCell(pair.ownerReply),
      csvCell(pair.tags.join('|')),
      pair.qualityScore.toFixed(2),
      pair.action,
    ].join(','),
  );
  return [header.join(','), ...rows].join('\n');
}

export type { ImportStats };
