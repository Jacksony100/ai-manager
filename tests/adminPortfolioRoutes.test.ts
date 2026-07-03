import { describe, expect, it } from 'vitest';
import {
  deriveServiceTags,
  selectRelevantCases,
  buildPortfolioReply,
  PORTFOLIO_SEED_CASES,
  type PortfolioCaseLike,
} from '../src/portfolio/portfolioService';
import { PortfolioSettingsSchema } from '../src/settings/settingsService';

// Reproduces the /admin/portfolio/preview pipeline (spec §9) without a DB: the
// route runs exactly deriveServiceTags → selectRelevantCases → buildPortfolioReply.
const ACTIVE = PORTFOLIO_SEED_CASES.map((c) => ({ ...c, tags: [], businessValue: null, isActive: true })) as unknown as PortfolioCaseLike[];

function preview(text: string, over: Record<string, unknown> = {}) {
  const settings = PortfolioSettingsSchema.parse(over);
  const tags = deriveServiceTags(text);
  const nicheKnown = tags.length > 0;
  const shouldPick =
    settings.portfolioEnabled &&
    settings.portfolioReplyMode === 'relevant_cases_and_link' &&
    (!settings.portfolioAskNicheBeforeCases || nicheKnown);
  const cases = shouldPick
    ? selectRelevantCases(ACTIVE, {
        text,
        serviceTags: tags,
        limit: settings.portfolioMaxCasesInReply,
        includePrivate: settings.portfolioIncludePrivateCases,
      })
    : [];
  const reply = settings.portfolioEnabled
    ? buildPortfolioReply({ settings, cases, nicheKnown })
    : `Конечно. Портфолио: ${settings.portfolioSourceUrl}`;
  return { tags, cases: cases.map((c) => c.slug), reply };
}

describe('/admin/portfolio/preview contract (spec §9)', () => {
  it('CRM request → CRM cases + link', () => {
    const p = preview('есть кейсы по CRM?');
    expect(p.tags).toContain('crm');
    expect(p.cases.length).toBeGreaterThan(0);
    expect(p.reply).toContain('https://example.com/');
  });

  it('unknown niche + askNicheBeforeCases → no cases, still links + asks niche', () => {
    const p = preview('покажите портфолио', { portfolioAskNicheBeforeCases: true });
    expect(p.cases.length).toBe(0);
    expect(p.reply.toLowerCase()).toContain('ниша');
  });

  it('disabled portfolio → only a neutral link', () => {
    const p = preview('покажите работы', { portfolioEnabled: false });
    expect(p.cases.length).toBe(0);
    expect(p.reply).toContain('https://example.com/');
    expect(p.reply).not.toContain('1.');
  });

  it('caps the number of cases to the setting', () => {
    const p = preview('нужен сайт, crm, ai и магазин', { portfolioMaxCasesInReply: 2 });
    expect(p.cases.length).toBeLessThanOrEqual(2);
  });
});
