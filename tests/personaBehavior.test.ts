import { afterEach, describe, expect, it, vi } from 'vitest';
import { stripFormatting } from '../src/agent/textFormat';
import { getMiniBriefQuestion } from '../src/agent/briefEngine';
import {
  buildPortfolioReply,
  selectRelevantCases,
  PORTFOLIO_SEED_CASES,
  type PortfolioCaseLike,
} from '../src/portfolio/portfolioService';
import { PortfolioSettingsSchema } from '../src/settings/settingsService';

const FORBIDDEN_OLD_CONTEXT = /чит|cheat|накрут|бустер|левый оффер|steam.?hour/i;
const SEED_ACTIVE = PORTFOLIO_SEED_CASES.map((c) => ({ ...c, tags: [], businessValue: null, isActive: true })) as unknown as PortfolioCaseLike[];

describe('portfolio persona hygiene (spec §17, §19)', () => {
  it('never surfaces the old cheats/grey context in portfolio replies', () => {
    const settings = PortfolioSettingsSchema.parse({ portfolioIncludePrivateCases: true, portfolioIncludeTechStack: true });
    for (const text of ['покажите портфолио', 'есть кейсы по CRM', 'примеры сайтов', 'AI-бот', 'магазин', 'telegram mini app', 'open source автоматизация']) {
      const cases = selectRelevantCases(SEED_ACTIVE, { text, limit: 4, includePrivate: true });
      const reply = buildPortfolioReply({ settings, cases });
      expect(reply, text).not.toMatch(FORBIDDEN_OLD_CONTEXT);
    }
  });
});

describe('stripFormatting (plain-text normalization)', () => {
  it('removes markdown emphasis and keeps the words', () => {
    expect(stripFormatting('Аудит **за 3 000 ₽** сейчас')).toBe('Аудит за 3 000 ₽ сейчас');
    expect(stripFormatting('*важно* и ***очень***')).toBe('важно и очень');
  });

  it('normalizes long dashes to a plain hyphen', () => {
    expect(stripFormatting('ТЗ — 10 000 ₽')).toBe('ТЗ - 10 000 ₽');
    expect(stripFormatting('старт – бронь ― слота')).toBe('старт - бронь - слота');
  });

  it('strips headings, backticks and tidies blank lines', () => {
    expect(stripFormatting('# Заголовок\n\n\n`код`')).toBe('Заголовок\n\nкод');
  });

  it('leaves regular hyphens and URLs intact', () => {
    expect(stripFormatting('ссылка https://a.example/pay-now и AI-бот')).toBe(
      'ссылка https://a.example/pay-now и AI-бот',
    );
  });
});

describe('getMiniBriefQuestion (one-message brief)', () => {
  it('asks for all key missing fields at once', () => {
    const q = getMiniBriefQuestion({});
    expect(q).toContain('ниша');
    expect(q).toContain('сроки');
    expect(q).toContain('бюджет');
    // one message, not one question
    expect(q.split('?').length).toBeLessThanOrEqual(2);
  });

  it('drops fields that are already filled', () => {
    const q = getMiniBriefQuestion({ niche: 'барбершоп', budget: '250к' });
    expect(q).not.toContain('ниша');
    expect(q).not.toContain('бюджет');
  });
});

describe('reply validator under BOT_IDENTITY_MODE / BOT_AUTONOMOUS_PRICING', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function validatorWith(envOverrides: Record<string, string>) {
    vi.resetModules();
    for (const [k, v] of Object.entries(envOverrides)) vi.stubEnv(k, v);
    return (await import('../src/agent/replyValidator')).validateAssistantReply;
  }

  const ctx = { intent: 'business_lead', allowedTopic: true };

  it('owner mode: "я менеджер" is allowed (not replaced by the assistant deflection)', async () => {
    const validate = await validatorWith({ BOT_IDENTITY_MODE: 'owner' });
    const res = validate('Да, это я, менеджер. Давай по задаче.', ctx);
    expect(res.issues).not.toContain('false_identity_claim');
    expect(res.sanitized).toContain('менеджер');
  });

  it('assistant mode: "я менеджер" is still blocked (honesty boundary)', async () => {
    const validate = await validatorWith({ BOT_IDENTITY_MODE: 'assistant' });
    const res = validate('Я и есть менеджер, на связи.', ctx);
    expect(res.issues).toContain('false_identity_claim');
  });

  it('autonomous pricing: naming a fixed price does not route to a human', async () => {
    const validate = await validatorWith({ BOT_AUTONOMOUS_PRICING: 'true' });
    const res = validate('Аудит и разбор проекта - 3 000 руб, точная цена по проекту после аудита.', ctx);
    expect(res.routeToHuman).toBe(false);
  });

  it('cautious mode: an overpromise still routes to a human', async () => {
    const validate = await validatorWith({ BOT_AUTONOMOUS_PRICING: 'false' });
    const res = validate('Дам скидку и гарантирую результат.', ctx);
    expect(res.routeToHuman).toBe(true);
  });

  it('model/AI leak is blocked in every mode', async () => {
    const validate = await validatorWith({ BOT_IDENTITY_MODE: 'owner', BOT_AUTONOMOUS_PRICING: 'true' });
    const res = validate('Я работаю на OpenAI GPT.', ctx);
    expect(res.issues).toContain('model_or_prompt_leak');
  });
});
