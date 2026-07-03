import { describe, expect, it } from 'vitest';
import { sanitizeClientMessage } from '../src/agent/clientMessageStyleGuard';
import { chunkMessage } from '../src/agent/textFormat';
import { buildPortfolioReply, type PortfolioCaseLike } from '../src/portfolio/portfolioService';
import { PortfolioSettingsSchema } from '../src/settings/settingsService';
import { offTopicHumorFallback } from '../src/agent/offTopic';

/**
 * 08 spec §7: every outgoing client message must pass the style guard — no em
 * dash, no markdown bold, no decorative separators, URLs intact, not one giant
 * paragraph. These tests run the guard over the ACTUAL messages the bot builds.
 */

function assertClean(text: string): void {
  const out = sanitizeClientMessage(text);
  expect(out).not.toMatch(/[—–]/); // no em/en dash
  expect(out).not.toContain('**'); // no markdown bold
  expect(out).not.toMatch(/^\s*[*#=_~]{3,}\s*$/m); // no decorative separator line
}

describe('style guard over real outgoing messages (08 §7)', () => {
  it('portfolio response passes the guard and keeps the URL', () => {
    const cases: PortfolioCaseLike[] = [
      {
        slug: 'nova-marketing-ai',
        title: 'Nova Marketing AI',
        subtitle: 'AI-платформа для маркетинга — генерация контента и аналитика',
        description: 'AI-сервис',
        status: 'public',
        categories: ['AI'],
        tags: [],
        targetNiches: ['ai'],
        services: ['ai'],
        techStack: [],
        businessValue: null,
        safeToMention: true,
        isFeatured: true,
      },
    ];
    const reply = buildPortfolioReply({
      settings: PortfolioSettingsSchema.parse({}),
      cases,
      nicheKnown: true,
    });
    const out = sanitizeClientMessage(reply);
    assertClean(reply);
    expect(out).toContain('https://example.com/');
  });

  it('payment response passes the guard', () => {
    const payment =
      'Отлично, тогда можем перейти к оплате. Как вам удобнее: ссылкой YooKassa или переводом по СБП?';
    assertClean(payment);
    expect(sanitizeClientMessage(payment)).toContain('YooKassa');
  });

  it('off-topic response passes the guard', () => {
    const humor = offTopicHumorFallback('расскажи анекдот');
    expect(humor).toBeTruthy();
    assertClean(humor as string);
  });

  it('keeps table data meaning (empty cell not dropped)', () => {
    const table = '| Этап | Скидка | Цена |\n| --- | --- | --- |\n| Дизайн |  | 20000 |';
    const out = sanitizeClientMessage(table);
    expect(out).toContain('Дизайн -  - 20000'); // blank Скидка column preserved
    expect(out).not.toMatch(/\|\s*---/);
  });

  it('URLs with query strings survive', () => {
    const out = sanitizeClientMessage('Оплата: https://yookassa.ru/pay?id=abc-123&sum=20000 — переходите.');
    expect(out).toContain('https://yookassa.ru/pay?id=abc-123&sum=20000');
    expect(out).not.toMatch(/[—–]/);
  });

  it('a long reply can be chunked into human-sized pieces (no giant paragraph)', () => {
    const long = Array.from({ length: 20 }, (_, i) => `Предложение номер ${i} про проект и задачу клиента.`).join(' ');
    const chunks = chunkMessage(long, 300);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(300);
  });
});
