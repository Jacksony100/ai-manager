import { describe, expect, it } from 'vitest';
import { renderTemplate, DEFAULT_TEMPLATES } from '../src/settings/templates';
import { chunkMessage } from '../src/agent/textFormat';
import { planDelayMs } from '../src/agent/delayPlanner';
import { AiManagerSettingsSchema } from '../src/settings/settingsService';

describe('renderTemplate (spec §11)', () => {
  it('substitutes known variables and drops unknown/empty ones', () => {
    const out = renderTemplate('Здравствуйте, {client_name}! Смета: {estimate_lines}. Итого {total_range}. {missing}', {
      client_name: 'Иван',
      estimate_lines: '- Лендинг: от 20 000 ₽',
      total_range: 'от 20 000 ₽',
    });
    expect(out).toContain('Иван');
    expect(out).toContain('от 20 000 ₽');
    expect(out).not.toContain('{');
  });

  it('ships a full default template set', () => {
    const keys = DEFAULT_TEMPLATES.map((t) => t.key);
    expect(keys).toContain('greeting');
    expect(keys).toContain('payment_question');
    expect(keys).toContain('off_topic_bridge');
    expect(keys.length).toBeGreaterThanOrEqual(20);
  });

  it('ships portfolio + urgent templates (spec §15)', () => {
    const byKey = Object.fromEntries(DEFAULT_TEMPLATES.map((t) => [t.key, t.body]));
    for (const key of ['portfolio_link', 'portfolio_summary', 'portfolio_cases', 'portfolio_after_cta', 'urgent_client_handoff', 'urgent_payment_handoff']) {
      expect(byKey[key], key).toBeTruthy();
    }
    // The new placeholders substitute cleanly.
    const rendered = renderTemplate(byKey.portfolio_cases, {
      portfolio_url: 'https://example.com/',
      case_lines: '1. Nova Marketing AI — AI-платформа',
    });
    expect(rendered).toContain('https://example.com/');
    expect(rendered).toContain('Nova Marketing AI');
    expect(rendered).not.toContain('{');
  });
});

describe('chunkMessage (spec §9)', () => {
  it('keeps short text as a single chunk', () => {
    expect(chunkMessage('короткий ответ', 600)).toEqual(['короткий ответ']);
  });

  it('splits a long text into multiple chunks under the limit', () => {
    const para = 'Предложение. '.repeat(40); // ~520 chars
    const text = `${para}\n\n${para}`;
    const chunks = chunkMessage(text, 300);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(300);
  });
});

describe('planDelayMs — settings-driven speed (spec §9, §15.11)', () => {
  it('instant → 0', () => {
    expect(planDelayMs('normal', AiManagerSettingsSchema.parse({ answerSpeedMode: 'instant' }))).toBe(0);
  });

  it('fast → 1–3s', () => {
    const ms = planDelayMs('normal', AiManagerSettingsSchema.parse({ answerSpeedMode: 'fast' }));
    expect(ms).toBeGreaterThanOrEqual(1000);
    expect(ms).toBeLessThanOrEqual(3000);
  });

  it('custom → within min/max seconds', () => {
    const s = AiManagerSettingsSchema.parse({ answerSpeedMode: 'custom', minAnswerDelaySec: 5, maxAnswerDelaySec: 8 });
    const ms = planDelayMs('normal', s);
    expect(ms).toBeGreaterThanOrEqual(5000);
    expect(ms).toBeLessThanOrEqual(8000);
  });
});
