import { describe, expect, it } from 'vitest';
import {
  buildNoteChunks,
  collectInlineTags,
  parseFrontmatter,
  shouldImportNote,
  splitIntoSections,
  stripObsidianSyntax,
} from '../src/ingestion/obsidianImporter';

describe('obsidian frontmatter', () => {
  it('parses scalars, inline arrays and multi-line lists', () => {
    const { data, body } = parseFrontmatter(
      '---\ntitle: Цены\ntype: service\ntags: [pricing, sales]\nrefs:\n  - a\n  - b\n---\nТело заметки',
    );
    expect(data.title).toBe('Цены');
    expect(data.type).toBe('service');
    expect(data.tags).toEqual(['pricing', 'sales']);
    expect(data.refs).toEqual(['a', 'b']);
    expect(body.trim()).toBe('Тело заметки');
  });

  it('returns the whole text as body when there is no frontmatter', () => {
    const { data, body } = parseFrontmatter('# Заголовок\nтекст');
    expect(data).toEqual({});
    expect(body).toBe('# Заголовок\nтекст');
  });
});

describe('obsidian syntax stripping', () => {
  it('resolves wikilinks, removes embeds/comments, keeps prose', () => {
    const out = stripObsidianSyntax(
      'См. [[Проекты/CRM|CRM-система]] и [[Аудит]]. ![[schema.png]] %%todo%% Обычный текст. #продажи',
    );
    expect(out).toContain('CRM-система');
    expect(out).toContain('Аудит');
    expect(out).not.toContain('schema.png');
    expect(out).not.toContain('todo');
    expect(out).toContain('продажи');
    expect(out).not.toContain('#продажи');
  });

  it('collects inline tags', () => {
    expect(collectInlineTags('текст #Продажи и #crm/setup').sort()).toEqual(['crm/setup', 'продажи']);
  });
});

describe('obsidian chunking', () => {
  it('splits by headings and drops tiny sections', () => {
    const sections = splitIntoSections(
      'Преамбула — общее описание услуг и подхода к работе.\n\n## Цены\nАудит проекта стоит 3000 рублей.\n\n## Сроки\nx',
    );
    const titles = sections.map((s) => s.title);
    expect(titles).toContain('Цены');
    // "x" under Сроки is below MIN_CHUNK_CHARS and is dropped.
    expect(sections.find((s) => s.title === 'Сроки')).toBeUndefined();
  });

  it('sub-splits an oversized section', () => {
    const big = Array.from({ length: 10 }, (_, i) => `Параграф ${i} ${'слово '.repeat(40)}`).join('\n\n');
    const sections = splitIntoSections(`## Big\n${big}`, 500);
    expect(sections.length).toBeGreaterThan(1);
    expect(sections.every((s) => s.title === 'Big')).toBe(true);
  });

  it('builds typed chunks with title/tags/source from a note', () => {
    const chunks = buildNoteChunks({
      relPath: 'Playbook/Цены.md',
      data: { type: 'service', tags: ['pricing'] },
      body: '## Аудит\nКороткий разбор проекта за 3000 ₽, чтобы зафиксировать задачу.',
      defaultType: 'rule',
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].type).toBe('service');
    expect(chunks[0].title).toBe('Аудит');
    expect(chunks[0].tags).toContain('pricing');
    expect(chunks[0].source).toBe('obsidian:Playbook/Цены.md');
  });

  it('falls back to the file name as title and default type', () => {
    const chunks = buildNoteChunks({
      relPath: 'Заметки/О компании.md',
      data: {},
      body: 'Мы делаем сайты, CRM и AI-ботов под ключ для малого бизнеса и студий.',
      defaultType: 'rule',
    });
    expect(chunks[0].type).toBe('rule');
    expect(chunks[0].title).toBe('О компании');
  });
});

describe('obsidian opt-in/out', () => {
  it('imports by default and honors a falsey memory flag', () => {
    expect(shouldImportNote({})).toBe(true);
    expect(shouldImportNote({ memory: 'false' })).toBe(false);
    expect(shouldImportNote({ agent: 'no' })).toBe(false);
  });

  it('with requireFlag imports only notes where the flag is truthy', () => {
    expect(shouldImportNote({ memory: 'true' }, 'memory')).toBe(true);
    expect(shouldImportNote({}, 'memory')).toBe(false);
  });
});
