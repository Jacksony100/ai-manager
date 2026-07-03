import { describe, expect, it } from 'vitest';
import {
  assertNamespace,
  chunkMarkdown,
  isAllowedNamespace,
  planChunkSync,
  sha256,
} from '../src/memory/memoryService';

describe('memory namespaces', () => {
  it('allows only the whitelisted namespaces', () => {
    for (const ns of ['style', 'kb', 'pricing', 'policy', 'case', 'objection']) {
      expect(isAllowedNamespace(ns)).toBe(true);
    }
    expect(isAllowedNamespace('private')).toBe(false);
    expect(isAllowedNamespace('diary')).toBe(false);
    expect(isAllowedNamespace('')).toBe(false);
  });

  it('assertNamespace throws for a private/unknown namespace', () => {
    expect(() => assertNamespace('private-notes')).toThrow(/not allowed/);
    expect(assertNamespace('kb')).toBe('kb');
  });
});

describe('chunkMarkdown', () => {
  it('splits on headings and keeps small sections whole', () => {
    const chunks = chunkMarkdown('# Цены\nЛендинг от 60к.\n\n## Сроки\n2-3 недели.');
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toContain('Цены');
    expect(chunks[1]).toContain('Сроки');
  });

  it('splits an oversized section on paragraph boundaries', () => {
    const paragraph = 'а'.repeat(400);
    const text = `# Раздел\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}`;
    const chunks = chunkMarkdown(text, { maxChars: 500 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(500);
  });

  it('hard-wraps a single paragraph longer than maxChars', () => {
    const chunks = chunkMarkdown('б'.repeat(1200), { maxChars: 500 });
    expect(chunks.length).toBe(3);
  });

  it('drops empty content', () => {
    expect(chunkMarkdown('\n\n  \n')).toEqual([]);
  });
});

describe('planChunkSync (incremental import)', () => {
  it('re-embeds nothing when the text is unchanged', () => {
    const texts = ['первый чанк', 'второй чанк'];
    const existing = texts.map((text, chunkIndex) => ({ chunkIndex, textHash: sha256(text) }));
    const plan = planChunkSync(existing, texts);
    expect(plan.toWrite).toHaveLength(0);
    expect(plan.unchangedIndexes).toEqual([0, 1]);
    expect(plan.deleteIndexes).toEqual([]);
  });

  it('rewrites only the changed chunk', () => {
    const existing = [
      { chunkIndex: 0, textHash: sha256('старый текст') },
      { chunkIndex: 1, textHash: sha256('второй чанк') },
    ];
    const plan = planChunkSync(existing, ['новый текст', 'второй чанк']);
    expect(plan.toWrite).toEqual([
      { chunkIndex: 0, text: 'новый текст', textHash: sha256('новый текст') },
    ]);
    expect(plan.unchangedIndexes).toEqual([1]);
  });

  it('deletes trailing chunks when the document shrank', () => {
    const existing = [0, 1, 2].map((chunkIndex) => ({ chunkIndex, textHash: sha256(`c${chunkIndex}`) }));
    const plan = planChunkSync(existing, ['c0']);
    expect(plan.deleteIndexes).toEqual([1, 2]);
    expect(plan.unchangedIndexes).toEqual([0]);
  });

  it('writes everything for a brand-new document', () => {
    const plan = planChunkSync([], ['a', 'b']);
    expect(plan.toWrite).toHaveLength(2);
    expect(plan.deleteIndexes).toEqual([]);
  });
});
