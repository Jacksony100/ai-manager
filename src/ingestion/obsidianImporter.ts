import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { prisma } from '../db/prisma';
import { redactText, type RedactionFinding, type RedactLevel } from './redaction';

/**
 * Import an Obsidian vault (a folder of Markdown notes) into the style-memory
 * store as StyleChunk rows. Notes are your knowledge base / playbook / service
 * descriptions / objection handling — free-form prose, not dialogue — so they
 * become retrievable `rule`/`service`/`objection`/`playbook` chunks (the same
 * store searchRelevantStyle + the playbook excerpt already read from), NOT
 * conversation examples.
 *
 * The parsing/chunking helpers are pure (no FS/DB) so they can be unit tested.
 * analyzeObsidianVault reads files but touches neither DB nor network (powers
 * --dry-run); commitObsidianChunks persists.
 */

export const OBSIDIAN_SOURCE_PREFIX = 'obsidian:';
const VALID_TYPES = ['phrase', 'example', 'rule', 'objection', 'service', 'playbook'];
const DEFAULT_MAX_CHARS = 1500;
const MIN_CHUNK_CHARS = 20;

export interface ObsidianChunk {
  type: string;
  title: string | null;
  content: string;
  tags: string[];
  source: string;
  score: number;
}

// ---------------------------------------------------------------------------
// Pure Markdown / frontmatter helpers.
// ---------------------------------------------------------------------------

export interface ParsedFrontmatter {
  data: Record<string, string | string[]>;
  body: string;
}

/** Parse a leading YAML-ish `--- ... ---` frontmatter block (minimal subset). */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // strip a leading UTF-8 BOM
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: {}, body: text };

  const data: Record<string, string | string[]> = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rest = kv[2].trim();
    if (rest.startsWith('[') && rest.endsWith(']')) {
      data[key] = rest
        .slice(1, -1)
        .split(',')
        .map((value) => value.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else if (rest === '') {
      // Possible multi-line list: subsequent "- item" lines.
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        items.push(lines[(i += 1)].replace(/^\s*-\s+/, '').trim().replace(/^["']|["']$/g, ''));
      }
      data[key] = items.length > 0 ? items : '';
    } else {
      data[key] = rest.replace(/^["']|["']$/g, '');
    }
  }

  return { data, body: text.slice(match[0].length) };
}

/** Strip Obsidian-specific syntax so only human-readable prose remains. */
export function stripObsidianSyntax(text: string): string {
  return text
    .replace(/%%[\s\S]*?%%/g, '') // Obsidian comments
    .replace(/!\[\[[^\]]*\]\]/g, '') // embeds ![[...]]
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // markdown images
    .replace(/\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
      const alias = inner.includes('|') ? inner.split('|').pop()! : inner;
      return alias.replace(/^.*\//, '').replace(/#.*$/, '').trim(); // drop path + heading anchor
    })
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // markdown links -> text
    .replace(/(^|\s)#([\p{L}\p{N}_/-]+)/gu, '$1$2') // inline #tag -> tag (keep word)
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/** Collect inline `#tags` (Obsidian style). */
export function collectInlineTags(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
    tags.add(match[1].toLowerCase());
  }
  return [...tags];
}

/** Split a note body into heading-delimited sections, sub-splitting oversized ones. */
export function splitIntoSections(
  body: string,
  maxChars = DEFAULT_MAX_CHARS,
): Array<{ title: string | null; content: string }> {
  const lines = body.split(/\r?\n/);
  const sections: Array<{ title: string | null; content: string }> = [];
  let currentTitle: string | null = null;
  let buffer: string[] = [];

  const flush = (): void => {
    const content = buffer.join('\n').trim();
    if (content) sections.push({ title: currentTitle, content });
    buffer = [];
  };

  for (const line of lines) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flush();
      currentTitle = heading[1].trim() || null;
    } else {
      buffer.push(line);
    }
  }
  flush();

  // Sub-split any section longer than maxChars along paragraph boundaries.
  const result: Array<{ title: string | null; content: string }> = [];
  for (const section of sections) {
    if (section.content.length <= maxChars) {
      result.push(section);
      continue;
    }
    let acc = '';
    for (const paragraph of section.content.split(/\n{2,}/)) {
      if (acc && acc.length + paragraph.length > maxChars) {
        result.push({ title: section.title, content: acc.trim() });
        acc = '';
      }
      acc = acc ? `${acc}\n\n${paragraph}` : paragraph;
    }
    if (acc.trim()) result.push({ title: section.title, content: acc.trim() });
  }

  return result.filter((section) => section.content.length >= MIN_CHUNK_CHARS);
}

function validType(value: unknown, fallback: string): string {
  return typeof value === 'string' && VALID_TYPES.includes(value) ? value : fallback;
}

/** Build retrievable chunks from a single parsed note. Pure. */
export function buildNoteChunks(input: {
  relPath: string;
  data: Record<string, string | string[]>;
  body: string;
  defaultType: string;
  maxChars?: number;
}): ObsidianChunk[] {
  const { relPath, data, body, defaultType } = input;
  const type = validType(data.type, defaultType);
  const baseTitle =
    (typeof data.title === 'string' && data.title.trim()) ||
    path.basename(relPath).replace(/\.md$/i, '');
  const frontTags = Array.isArray(data.tags)
    ? data.tags
    : typeof data.tags === 'string' && data.tags
      ? [data.tags]
      : [];
  const tags = [...new Set([...frontTags, ...collectInlineTags(body)].map((tag) => tag.toLowerCase()))];
  const score = Number(data.score) > 0 ? Number(data.score) : 1;
  const source = `${OBSIDIAN_SOURCE_PREFIX}${relPath.replace(/\\/g, '/')}`;

  const stripped = stripObsidianSyntax(body);
  return splitIntoSections(stripped, input.maxChars).map((section) => ({
    type,
    title: section.title ?? baseTitle,
    content: section.content,
    tags,
    source,
    score,
  }));
}

/** Whether a note opts in. A `memory:/agent:` frontmatter flag set to a falsey value opts out. */
export function shouldImportNote(data: Record<string, string | string[]>, requireFlag?: string): boolean {
  const truthy = (value: string | string[] | undefined): boolean => {
    const raw = Array.isArray(value) ? value[0] : value;
    return typeof raw === 'string' && ['true', '1', 'yes', 'on'].includes(raw.toLowerCase());
  };
  const falsey = (value: string | string[] | undefined): boolean => {
    const raw = Array.isArray(value) ? value[0] : value;
    return typeof raw === 'string' && ['false', '0', 'no', 'off'].includes(raw.toLowerCase());
  };
  if (requireFlag) return truthy(data[requireFlag]);
  if (falsey(data.memory) || falsey(data.agent)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// FS analysis + DB commit.
// ---------------------------------------------------------------------------

export interface ObsidianImportOptions {
  vaultPath: string;
  redactLevel: RedactLevel;
  defaultType?: string;
  requireFlag?: string;
  excludePath?: string;
  maxChars?: number;
}

export interface ObsidianAnalysis {
  vaultPath: string;
  redactLevel: RedactLevel;
  chunks: ObsidianChunk[];
  findings: RedactionFinding[];
  stats: {
    filesScanned: number;
    filesImported: number;
    filesSkipped: number;
    chunks: number;
    redactionFindings: number;
    findingsByType: Record<string, number>;
    chunksByType: Record<string, number>;
    sampleTitles: string[];
  };
}

function listMarkdownFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.') || entry === 'node_modules') continue; // .obsidian, .trash, .git...
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...listMarkdownFiles(full, base));
    } else if (/\.md$/i.test(entry)) {
      out.push(path.relative(base, full));
    }
  }
  return out;
}

export function analyzeObsidianVault(options: ObsidianImportOptions): ObsidianAnalysis {
  const defaultType = options.defaultType ?? 'rule';
  const relPaths = listMarkdownFiles(options.vaultPath).filter(
    (rel) => !options.excludePath || !rel.toLowerCase().includes(options.excludePath.toLowerCase()),
  );

  const chunks: ObsidianChunk[] = [];
  const dedupedFindings = new Map<string, RedactionFinding>();
  const stats: ObsidianAnalysis['stats'] = {
    filesScanned: relPaths.length,
    filesImported: 0,
    filesSkipped: 0,
    chunks: 0,
    redactionFindings: 0,
    findingsByType: {},
    chunksByType: {},
    sampleTitles: [],
  };

  for (const rel of relPaths) {
    const raw = readFileSync(path.join(options.vaultPath, rel), 'utf8');
    const { data, body } = parseFrontmatter(raw);
    if (!shouldImportNote(data, options.requireFlag)) {
      stats.filesSkipped += 1;
      continue;
    }

    const noteChunks = buildNoteChunks({ relPath: rel, data, body, defaultType, maxChars: options.maxChars });
    if (noteChunks.length === 0) {
      stats.filesSkipped += 1;
      continue;
    }
    stats.filesImported += 1;

    for (const chunk of noteChunks) {
      const redacted = redactText(chunk.content, options.redactLevel);
      for (const finding of redacted.findings) {
        stats.findingsByType[finding.type] = (stats.findingsByType[finding.type] ?? 0) + 1;
        stats.redactionFindings += 1;
        dedupedFindings.set(`${finding.type}:${finding.valueHash}`, finding);
      }
      stats.chunksByType[chunk.type] = (stats.chunksByType[chunk.type] ?? 0) + 1;
      chunks.push({ ...chunk, content: redacted.text });
    }
  }

  stats.chunks = chunks.length;
  stats.sampleTitles = chunks.slice(0, 8).map((chunk) => chunk.title ?? '(без заголовка)');

  return {
    vaultPath: options.vaultPath,
    redactLevel: options.redactLevel,
    chunks,
    findings: [...dedupedFindings.values()],
    stats,
  };
}

export interface ObsidianCommitResult {
  deleted: number;
  inserted: number;
  redactionFindings: number;
}

/**
 * Full re-sync of the `obsidian:` StyleChunk namespace: drop everything
 * previously imported from a vault, then insert the current analysis. Embeddings
 * are added afterwards via reindex (rows are inserted with an empty embedding).
 */
export async function commitObsidianChunks(analysis: ObsidianAnalysis): Promise<ObsidianCommitResult> {
  const deleted = await prisma.styleChunk.deleteMany({
    where: { source: { startsWith: OBSIDIAN_SOURCE_PREFIX } },
  });

  let inserted = 0;
  if (analysis.chunks.length > 0) {
    const created = await prisma.styleChunk.createMany({
      data: analysis.chunks.map((chunk) => ({
        type: chunk.type,
        title: chunk.title,
        content: chunk.content,
        tags: chunk.tags,
        source: chunk.source,
        score: chunk.score,
        embedding: [],
      })),
    });
    inserted = created.count;
  }

  if (analysis.findings.length > 0) {
    await prisma.redactionFinding.createMany({
      data: analysis.findings.map((finding) => ({
        sourceType: 'obsidian',
        sourceId: analysis.vaultPath,
        findingType: finding.type,
        valueHash: finding.valueHash,
        action: 'redacted',
      })),
    });
  }

  return { deleted: deleted.count, inserted, redactionFindings: analysis.findings.length };
}
