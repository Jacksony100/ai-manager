import { describe, expect, it, vi } from 'vitest';

const audit = {
  id: 'svc-audit', slug: 'free-audit', title: 'Бесплатный аудит проекта', shortDescription: 'Аудит',
  priceType: 'free', isAuditFree: true, priceFrom: null, priceTo: null, fixedPrice: null, category: null,
};
const landing = {
  id: 'svc-landing', slug: 'landing', title: 'Лендинг под ключ', shortDescription: 'Лендинг',
  priceType: 'from', isAuditFree: false, priceFrom: 20000, priceTo: null, fixedPrice: null, category: null,
};
const widget = {
  id: 'svc-widget', slug: 'ai-widget', title: 'AI-виджет на сайт', shortDescription: 'Виджет',
  priceType: 'from', isAuditFree: false, priceFrom: 35000, priceTo: null, fixedPrice: null, category: null,
};

vi.mock('../src/catalog/catalogService', () => ({
  getActiveServices: vi.fn(async () => [audit, landing, widget]),
  getFreeAuditService: vi.fn(async () => audit),
  formatServicePrice: vi.fn(() => 'от 20 000 ₽'),
}));

import {
  buildEstimateDraft,
  formatEstimateLines,
  formatTotalRange,
} from '../src/agent/estimateEngine';

describe('buildEstimateDraft (spec §4)', () => {
  it('picks matching services from the catalog and prepends the free audit', async () => {
    const draft = await buildEstimateDraft({ latestText: 'нужен лендинг и ai-виджет на сайт' });
    const titles = draft.lines.map((l) => l.title);
    expect(titles).toContain('Бесплатный аудит проекта');
    expect(titles).toContain('Лендинг под ключ');
    expect(titles).toContain('AI-виджет на сайт');
    // audit is free (0) → total sums the paid lines only.
    expect(draft.totalFrom).toBe(55000);
  });

  it('falls back to featured paid services when nothing matches', async () => {
    const draft = await buildEstimateDraft({ latestText: 'просто хочу узнать' });
    expect(draft.lines.length).toBeGreaterThan(0);
  });
});

describe('estimate formatters', () => {
  it('formatEstimateLines renders free/from lines', () => {
    const text = formatEstimateLines([
      { title: 'Бесплатный аудит', quantity: 1, priceFrom: 0, priceTo: null, fixedPrice: null },
      { title: 'Лендинг', quantity: 1, priceFrom: 20000, priceTo: null, fixedPrice: null },
    ]);
    expect(text).toContain('бесплатно');
    expect(text).toContain('от 20 000 ₽');
  });

  it('renders a fixedPrice=0 line as free (not "0 ₽")', () => {
    const text = formatEstimateLines([{ title: 'Аудит', quantity: 1, priceFrom: 0, priceTo: null, fixedPrice: 0 }]);
    expect(text).toContain('бесплатно');
    expect(text).not.toContain('0 ₽');
  });

  it('formatTotalRange collapses to "от X" or a range', () => {
    expect(formatTotalRange({ totalFrom: 55000, totalTo: null })).toBe('от 55 000 ₽');
    expect(formatTotalRange({ totalFrom: 55000, totalTo: 90000 })).toBe('55 000–90 000 ₽');
  });
});
