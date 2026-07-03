import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractProjectBrief, extractProjectBriefWithLlm } from '../src/agent/brief/briefExtraction';
import { extractDocxText } from '../src/agent/brief/briefDocxParser';
import { FILLED_BRIEF_TEXT } from './helpers/makeDocx';

const TEMPLATE = path.join(__dirname, 'fixtures', 'brief-template.docx');

describe('briefExtraction (spec §1.6) — filled brief', () => {
  const { brief, isAlmostEmpty } = extractProjectBrief(FILLED_BRIEF_TEXT);

  it('maps contact / client data', () => {
    expect(brief.client.name).toContain('Иван');
    expect(brief.client.contactMethod?.toLowerCase()).toContain('telegram');
  });

  it('maps project type', () => {
    expect(brief.meta.projectType).toBe('Интернет-магазин');
    expect(brief.project.type).toContain('Интернет-магазин');
  });

  it('maps functionality (list) and payments', () => {
    expect(brief.functionality.required).toEqual(
      expect.arrayContaining(['каталог', 'корзина', 'оплата', 'личный кабинет']),
    );
    expect(brief.functionality.payments?.join(' ').toLowerCase()).toContain('юkassa'.toLowerCase());
  });

  it('maps timeline and budget', () => {
    expect(brief.timelineBudget.launchDate).toContain('сентября');
    expect(brief.timelineBudget.budget).toContain('300');
    // The budget must NOT bleed into the following section.
    expect(brief.timelineBudget.budget).not.toContain('Итоговый');
  });

  it('has no missing critical fields and a confident enough reply', () => {
    expect(isAlmostEmpty).toBe(false);
    expect(brief.meta.missingCriticalFields).toHaveLength(0);
    expect(brief.meta.confidence).toBeGreaterThan(0);
    expect(brief.meta.replyToClient.toLowerCase()).toContain('задачу понял');
    expect(brief.meta.summaryForManager).toContain('Интернет-магазин');
  });

  it('does NOT invent answers that are not in the file', () => {
    // The filled brief never mentions competitors / hosting / legal docs.
    expect(brief.market.competitors).toBeUndefined();
    expect(brief.technical.hosting).toBeUndefined();
    expect(brief.legal.documents).toBeUndefined();
  });
});

describe('briefExtraction — (almost) empty brief', () => {
  it('does not pretend a blank template is filled, and asks to fill key points', async () => {
    const text = await extractDocxText(readFileSync(TEMPLATE));
    const { brief, isAlmostEmpty } = extractProjectBrief(text);
    expect(isAlmostEmpty).toBe(true);
    expect(brief.meta.confidence).toBeLessThan(0.14);
    expect(brief.meta.urgencyLevel).toBe('warning');
    // No fabricated structured data.
    expect(brief.client.name).toBeUndefined();
    expect(brief.project.type).toBeUndefined();
    expect(brief.meta.replyToClient.toLowerCase()).toContain('почти нет ответов');
  });

  it('lowers confidence when fewer sections are answered', () => {
    const few = extractProjectBrief('3.1. Что нужно разработать?\nCRM для салона');
    const more = extractProjectBrief(FILLED_BRIEF_TEXT);
    expect(few.brief.meta.confidence).toBeLessThan(more.brief.meta.confidence);
  });
});

describe('extractProjectBriefWithLlm — falls back to deterministic', () => {
  it('returns the deterministic result when no chat function is supplied', async () => {
    const result = await extractProjectBriefWithLlm(FILLED_BRIEF_TEXT);
    expect(result.brief.meta.projectType).toBe('Интернет-магазин');
  });

  it('recovers from invalid LLM JSON', async () => {
    const result = await extractProjectBriefWithLlm(FILLED_BRIEF_TEXT, {
      chat: async () => 'definitely not json',
    });
    expect(result.brief.timelineBudget.budget).toContain('300');
  });
});
