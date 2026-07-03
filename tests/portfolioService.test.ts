import { describe, expect, it } from 'vitest';
import {
  deriveServiceTags,
  selectRelevantCases,
  buildPortfolioReply,
  formatCaseLines,
  PORTFOLIO_SEED_CASES,
  type PortfolioCaseLike,
} from '../src/portfolio/portfolioService';
import { PortfolioSettingsSchema } from '../src/settings/settingsService';

// Pure engine — no DB. Seed cases are the fixture (they carry the controlled
// service/category vocabulary the matcher keys off).
const CASES = PORTFOLIO_SEED_CASES.map((c) => ({
  ...c,
  tags: [],
  businessValue: null,
  isActive: true,
})) as unknown as PortfolioCaseLike[];

const slugs = (list: PortfolioCaseLike[]) => list.map((c) => c.slug);
const settings = (over: Record<string, unknown> = {}) => PortfolioSettingsSchema.parse(over);

describe('deriveServiceTags (spec §6)', () => {
  it('maps client phrasing to service tags', () => {
    expect(deriveServiceTags('нужен лендинг')).toContain('landing');
    expect(deriveServiceTags('есть кейсы по CRM?')).toContain('crm');
    expect(deriveServiceTags('нужен интернет-магазин')).toContain('ecommerce');
    expect(deriveServiceTags('AI-бот для продаж')).toContain('ai');
    expect(deriveServiceTags('телеграм мини-апп')).toEqual(expect.arrayContaining(['miniapp', 'telegram']));
  });
});

describe('selectRelevantCases (spec §6)', () => {
  it('landing/web request surfaces expert-landing cases', () => {
    const picked = selectRelevantCases(CASES, { text: 'нужен лендинг для психолога', limit: 3 });
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((c) => c.services.includes('landing') || c.services.includes('web'))).toBe(true);
  });

  it('CRM request surfaces CRM cases', () => {
    const picked = selectRelevantCases(CASES, { text: 'нужна CRM с заявками и кабинетом', limit: 3 });
    expect(picked.some((c) => c.services.includes('crm'))).toBe(true);
  });

  it('e-commerce request surfaces shop/catalog cases', () => {
    const picked = selectRelevantCases(CASES, { text: 'хочу интернет-магазин с каталогом', limit: 3 });
    expect(picked.some((c) => c.services.includes('ecommerce'))).toBe(true);
  });

  it('AI request surfaces AI/automation cases', () => {
    const picked = selectRelevantCases(CASES, { text: 'нужен AI-бот и автоматизация', limit: 3 });
    expect(slugs(picked)).toEqual(expect.arrayContaining(['nova-marketing-ai']));
  });

  it('mini app request surfaces miniapp/telegram cases', () => {
    const picked = selectRelevantCases(CASES, { text: 'telegram mini app для ресторана', limit: 4 });
    expect(picked.some((c) => c.services.includes('miniapp') || c.services.includes('telegram'))).toBe(true);
  });

  it('never surfaces unsafe (safeToMention=false) cases', () => {
    const withUnsafe = [...CASES, { ...CASES[0], slug: 'unsafe-demo', safeToMention: false }];
    const picked = selectRelevantCases(withUnsafe, { text: 'AI-платформа и автоматизация', limit: 6, includePrivate: true });
    expect(slugs(picked)).not.toContain('unsafe-demo');
  });

  it('hides NDA/private cases unless explicitly allowed', () => {
    const hidden = selectRelevantCases(CASES, { text: 'нужна b2b платформа, каталог и роли', limit: 5, includePrivate: false });
    expect(slugs(hidden)).not.toContain('atlas-crm');
    const shown = selectRelevantCases(CASES, { text: 'нужна b2b платформа, каталог и роли', limit: 5, includePrivate: true });
    expect(slugs(shown)).toContain('atlas-crm');
  });

  it('falls back to featured cases when nothing matches', () => {
    const picked = selectRelevantCases(CASES, { text: 'просто покажите работы', limit: 3 });
    expect(picked.length).toBe(3);
    expect(picked[0].isFeatured).toBe(true);
  });

  it('respects the limit (1..5)', () => {
    expect(selectRelevantCases(CASES, { text: 'сайт', limit: 2 }).length).toBe(2);
  });
});

describe('buildPortfolioReply (spec §8, §16)', () => {
  const cases = selectRelevantCases(CASES, { text: 'нужна CRM', limit: 2, includePrivate: true });

  it('link_only → link, no case list', () => {
    const out = buildPortfolioReply({ settings: settings({ portfolioReplyMode: 'link_only' }), cases });
    expect(out).toContain('https://example.com/');
    expect(out).not.toContain('1.');
  });

  it('relevant_cases_and_link → link + numbered cases + CTA', () => {
    const out = buildPortfolioReply({ settings: settings({ portfolioReplyMode: 'relevant_cases_and_link' }), cases });
    expect(out).toContain('https://example.com/');
    expect(out).toContain('1.');
    expect(out.toLowerCase()).toContain('ниша');
  });

  it('empty cases fall back to summary + link', () => {
    const out = buildPortfolioReply({ settings: settings({ portfolioReplyMode: 'relevant_cases_and_link' }), cases: [] });
    expect(out).toContain('https://example.com/');
    expect(out).not.toContain('1.');
  });

  it('never resurfaces old "cheats" context', () => {
    const out = buildPortfolioReply({ settings: settings(), cases });
    expect(out.toLowerCase()).not.toMatch(/чит|cheat|бустер|накрут/);
  });
});

describe('formatCaseLines', () => {
  it('includes tech stack only when asked', () => {
    const one = CASES.filter((c) => c.slug === 'nova-marketing-ai');
    expect(formatCaseLines(one, { includeTechStack: true })).toContain('стек:');
    expect(formatCaseLines(one, { includeTechStack: false })).not.toContain('стек:');
  });

  it('marks NDA cases without exposing them as public', () => {
    const nda = CASES.filter((c) => c.slug === 'atlas-crm');
    expect(formatCaseLines(nda)).toContain('NDA');
  });
});

describe('seed data hygiene (spec §19)', () => {
  it('contains no old cheats/grey offers in client-visible text', () => {
    for (const c of PORTFOLIO_SEED_CASES) {
      const blob = `${c.title} ${c.subtitle} ${c.description}`.toLowerCase();
      expect(blob).not.toMatch(/чит|накрут|левый оффер/);
    }
  });
});
