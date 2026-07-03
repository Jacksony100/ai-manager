import { createHash } from 'node:crypto';

/**
 * Memory v1 service boundaries (spec §7). The Prisma models MemoryDocument /
 * MemoryChunk are the storage; this module owns the pure logic the importer
 * and retrieval must agree on:
 *   - namespace allowlist (a private Obsidian note can never slip into the
 *     prompt through an unlisted namespace);
 *   - content/text hashing for incremental sync (unchanged file → no re-embed);
 *   - markdown chunking;
 *   - the chunk sync plan (create / keep / delete) for one document.
 * Everything here is pure and covered by tests; the DB-writing importer builds
 * on top of it.
 */

export const MEMORY_NAMESPACES = ['style', 'kb', 'pricing', 'policy', 'case', 'objection'] as const;
export type MemoryNamespace = (typeof MEMORY_NAMESPACES)[number];

/** Prompt priority (spec §P1.8): policy > lead memory > KB > style examples. */
export const PROMPT_SECTION_ORDER = ['policy', 'lead', 'kb', 'style'] as const;

export function isAllowedNamespace(value: string): value is MemoryNamespace {
  return (MEMORY_NAMESPACES as readonly string[]).includes(value);
}

export function assertNamespace(value: string): MemoryNamespace {
  if (!isAllowedNamespace(value)) {
    throw new Error(
      `Memory namespace "${value}" is not allowed (allowed: ${MEMORY_NAMESPACES.join(', ')})`,
    );
  }
  return value;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface ChunkOptions {
  /** Soft maximum characters per chunk. */
  maxChars?: number;
}

/**
 * Split markdown into retrieval-sized chunks: headings start a new chunk,
 * oversized sections are split on paragraph boundaries, and a paragraph longer
 * than maxChars is hard-wrapped. Returns trimmed non-empty chunks in order.
 */
export function chunkMarkdown(text: string, options: ChunkOptions = {}): string[] {
  const maxChars = options.maxChars ?? 1500;
  const sections = text.split(/\n(?=#{1,6}\s)/g);
  const chunks: string[] = [];

  for (const section of sections) {
    const trimmed = section.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      chunks.push(trimmed);
      continue;
    }
    let current = '';
    for (const paragraph of trimmed.split(/\n{2,}/g)) {
      const part = paragraph.trim();
      if (!part) continue;
      if (part.length > maxChars) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        for (let offset = 0; offset < part.length; offset += maxChars) {
          chunks.push(part.slice(offset, offset + maxChars).trim());
        }
        continue;
      }
      if (current && current.length + part.length + 2 > maxChars) {
        chunks.push(current);
        current = part;
      } else {
        current = current ? `${current}\n\n${part}` : part;
      }
    }
    if (current) chunks.push(current);
  }

  return chunks.filter(Boolean);
}

export interface ExistingChunkRef {
  chunkIndex: number;
  textHash: string;
}

export interface ChunkWritePlanItem {
  chunkIndex: number;
  text: string;
  textHash: string;
}

export interface ChunkSyncPlan {
  /** Chunks that need (re-)writing and a fresh embedding. */
  toWrite: ChunkWritePlanItem[];
  /** Indexes whose text hash is unchanged — keep row + embedding as-is. */
  unchangedIndexes: number[];
  /** Stale indexes past the new chunk count — delete. */
  deleteIndexes: number[];
}

/**
 * Incremental per-document sync plan: compare new chunk hashes against what is
 * stored. Only changed chunks are re-embedded; trailing leftovers are deleted.
 */
export function planChunkSync(existing: ExistingChunkRef[], nextTexts: string[]): ChunkSyncPlan {
  const byIndex = new Map(existing.map((chunk) => [chunk.chunkIndex, chunk.textHash]));
  const toWrite: ChunkWritePlanItem[] = [];
  const unchangedIndexes: number[] = [];

  nextTexts.forEach((text, chunkIndex) => {
    const textHash = sha256(text);
    if (byIndex.get(chunkIndex) === textHash) {
      unchangedIndexes.push(chunkIndex);
    } else {
      toWrite.push({ chunkIndex, text, textHash });
    }
  });

  const deleteIndexes = existing
    .map((chunk) => chunk.chunkIndex)
    .filter((index) => index >= nextTexts.length)
    .sort((a, b) => a - b);

  return { toWrite, unchangedIndexes, deleteIndexes };
}
