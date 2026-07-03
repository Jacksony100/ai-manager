import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BriefParseError,
  extractDocxText,
  isDocxFileName,
  isDocxMime,
  looksLikeBrief,
  parseBriefDocument,
} from '../src/agent/brief/briefDocxParser';
import { makeDocx, FILLED_BRIEF_PARAGRAPHS } from './helpers/makeDocx';

const TEMPLATE = path.join(__dirname, 'fixtures', 'brief-template.docx');

describe('briefDocxParser (spec §1.5)', () => {
  it('extracts text from a filled DOCX fixture', async () => {
    const buffer = makeDocx(FILLED_BRIEF_PARAGRAPHS);
    const text = await extractDocxText(buffer);
    expect(text).toContain('Интернет-магазин одежды под ключ');
    expect(text).toContain('до 300 000 рублей');
    // Paragraphs become newline-separated lines, no raw XML leaks through.
    expect(text).not.toMatch(/<w:/);
  });

  it('reads the real (compressed) Word template and keeps Russian intact', async () => {
    const buffer = readFileSync(TEMPLATE);
    const result = await parseBriefDocument({ buffer, fileName: 'brief-template.docx' });
    expect(result.text).toContain('БРИФ НА РАЗРАБОТКУ ПРОЕКТА');
    expect(result.text).toContain('Контактная информация');
    expect(result.charCount).toBeGreaterThan(1000);
    expect(result.isEmpty).toBe(false);
  });

  it('flags an (almost) empty DOCX', async () => {
    const empty = makeDocx(['   ']);
    const result = await parseBriefDocument({ buffer: empty, fileName: 'empty.docx' });
    expect(result.isEmpty).toBe(true);
  });

  it('throws a typed error for a non-DOCX buffer', async () => {
    await expect(extractDocxText(Buffer.from('this is not a docx'))).rejects.toBeInstanceOf(BriefParseError);
    await expect(extractDocxText(Buffer.from('this is not a docx'))).rejects.toMatchObject({ code: 'not_a_docx' });
  });

  it('rejects an unsupported format (image), accepts a plain-text fallback', async () => {
    await expect(
      parseBriefDocument({ buffer: Buffer.from([0xff, 0xd8, 0xff]), fileName: 'photo.jpg', mime: 'image/jpeg' }),
    ).rejects.toMatchObject({ code: 'unsupported_format' });

    const txt = await parseBriefDocument({
      buffer: Buffer.from('Ниша: кофейня. Нужен сайт. Бюджет 200000.', 'utf8'),
      fileName: 'brief.txt',
      mime: 'text/plain',
    });
    expect(txt.text).toContain('кофейня');
  });

  it('detects docx / brief-like files', () => {
    expect(isDocxFileName('БРИФ.docx')).toBe(true);
    expect(isDocxFileName('photo.png')).toBe(false);
    expect(isDocxMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
    expect(looksLikeBrief('project-brief.pdf')).toBe(true);
    expect(looksLikeBrief('бриф.pdf')).toBe(true);
    expect(looksLikeBrief('random.pdf')).toBe(false);
  });
});
