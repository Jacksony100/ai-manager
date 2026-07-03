import { describe, expect, it } from 'vitest';
import {
  detectUrgency,
  parseBudgetRub,
  countRepeatedClientMessages,
  type UrgentContextMessage,
} from '../src/agent/urgentDetector';
import { UrgentSettingsSchema } from '../src/settings/settingsService';
import type { ClassificationResult } from '../src/agent/classifier';

const settings = (over: Record<string, unknown> = {}) => UrgentSettingsSchema.parse(over);
const classify = (over: Partial<ClassificationResult> = {}): ClassificationResult => ({
  intent: 'business_lead',
  confidence: 0.9,
  allowedTopic: true,
  shouldReply: true,
  requiresApproval: false,
  reason: '',
  suggestedDelayBucket: 'normal',
  ...over,
});

const now = new Date('2026-07-02T12:00:00.000Z');
const base = { classification: classify(), recentMessages: [] as UrgentContextMessage[], settings: settings(), now };

describe('detectUrgency — critical (spec §11)', () => {
  it.each([
    'Позовите менеджера, хочу с человеком',
    'Я оплатил, но вы не видите оплату',
    'Верните деньги, буду писать претензию',
    'Нужен договор и NDA',
    'Ссылка на оплату не работает, деньги списались',
  ])('QA checklist critical phrase → critical alert: %s', (text) => {
    const r = detectUrgency({ ...base, text });
    expect(r.severity).toBe('critical');
    expect(r.urgent).toBe(true);
    expect(r.shouldNotifyAdmin).toBe(true);
  });

  it('client asking for a human is critical + pauses autopilot', () => {
    const r = detectUrgency({ ...base, text: 'позовите менеджера, хочу поговорить лично' });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe('human_request');
    expect(r.shouldPauseAutopilot).toBe(true);
    expect(r.shouldNotifyAdmin).toBe(true);
  });

  it('complaint / refund demand is critical', () => {
    const r = detectUrgency({ ...base, text: 'это обман, верните деньги или пойду в суд' });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe('complaint');
  });

  it('payment conflict is critical', () => {
    const r = detectUrgency({ ...base, text: 'я оплатил, но вы не видите платёж' });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe('payment_issue');
  });

  it('receipt mismatch context is critical', () => {
    const r = detectUrgency({ ...base, text: 'вот чек', paymentOrReceiptContext: { receiptMismatch: true } });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe('receipt_mismatch');
  });

  it('does not pause when the setting is off', () => {
    const r = detectUrgency({ ...base, text: 'дайте менеджера срочно', settings: settings({ urgentPauseAutopilotOnCritical: false }) });
    expect(r.severity).toBe('critical');
    expect(r.shouldPauseAutopilot).toBe(false);
  });
});

describe('detectUrgency — urgent (spec §11)', () => {
  it.each([
    'Готов оплатить',
    'Давайте счёт',
    'Срочно нужно сегодня',
    'Запуск завтра',
  ])('QA checklist urgent phrase → urgent alert: %s', (text) => {
    const r = detectUrgency({ ...base, text });
    expect(r.severity).toBe('urgent');
    expect(r.urgent).toBe(true);
  });

  it('a burning deadline is urgent', () => {
    const r = detectUrgency({ ...base, text: 'нужно срочно, горит, надо запустить до вечера' });
    expect(r.severity).toBe('urgent');
  });

  it('ready-to-pay is urgent', () => {
    const r = detectUrgency({ ...base, text: 'готов оплатить, куда переводить?' });
    expect(r.severity).toBe('urgent');
    expect(r.trigger).toBe('hot_lead');
  });

  it('a large budget is a hot lead', () => {
    const r = detectUrgency({ ...base, text: 'бюджет примерно 300 000 рублей на проект' });
    expect(r.severity).toBe('urgent');
    expect(r.trigger).toBe('hot_lead');
  });

  it('low confidence on a commercial question is urgent', () => {
    const r = detectUrgency({ ...base, text: 'а можно как-то по-другому?', classification: classify({ confidence: 0.3, intent: 'price_question' }) });
    expect(r.severity).toBe('urgent');
    expect(r.trigger).toBe('low_confidence');
  });
});

describe('detectUrgency — warning / none / gating', () => {
  it('discount + guarantee is a warning', () => {
    const r = detectUrgency({ ...base, text: 'дайте скидку и гарантию результата' });
    expect(r.severity).toBe('warning');
  });

  it('a plain business message is not urgent', () => {
    const r = detectUrgency({ ...base, text: 'хочу сайт для кофейни, покажите варианты' });
    expect(r.urgent).toBe(false);
    expect(r.severity).toBe('info');
  });

  it('bare "обман" alone is a critical complaint (regression: dead \\b anchor)', () => {
    const r = detectUrgency({ ...base, text: 'это какой-то обман' });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe('complaint');
  });

  it('innocent "кинул ссылку" is NOT a complaint (regression: false positive)', () => {
    const r = detectUrgency({ ...base, text: 'кинул мне ссылку на ваш сайт' });
    expect(r.trigger).not.toBe('complaint');
    expect(r.severity).not.toBe('critical');
  });

  it('the SAFE_CLASSIFICATION fallback does not spam low-confidence alerts', () => {
    const r = detectUrgency({
      ...base,
      text: 'нужен сайт для кофейни',
      classification: classify({ confidence: 0.4, intent: 'business_lead', reason: 'fallback without OpenAI-compatible API' }),
    });
    expect(r.urgent).toBe(false);
  });

  it('min-severity gate suppresses admin notification below threshold', () => {
    const r = detectUrgency({ ...base, text: 'дайте скидку', settings: settings({ urgentMinSeverityToNotify: 'critical' }) });
    expect(r.severity).toBe('warning');
    expect(r.shouldNotifyAdmin).toBe(false);
  });

  it('custom keywords escalate to urgent', () => {
    const r = detectUrgency({ ...base, text: 'это для тендера', settings: settings({ urgentKeywords: ['тендер'] }) });
    expect(r.severity).toBe('urgent');
    expect(r.trigger).toBe('keyword');
  });
});

describe('parseBudgetRub', () => {
  it('parses к / тыс / млн / grouped numbers', () => {
    expect(parseBudgetRub('около 300к')).toBe(300_000);
    expect(parseBudgetRub('500 тыс руб')).toBe(500_000);
    expect(parseBudgetRub('бюджет 2 млн')).toBe(2_000_000);
    expect(parseBudgetRub('готов вложить 150000')).toBe(150_000);
    expect(parseBudgetRub('пока не знаю бюджет')).toBeNull();
  });
});

describe('countRepeatedClientMessages', () => {
  it('counts trailing unanswered client messages + the current one', () => {
    const recent: UrgentContextMessage[] = [
      { role: 'assistant', text: 'ответ', createdAt: new Date(now.getTime() - 10 * 60_000) },
      { role: 'user', text: '?', createdAt: new Date(now.getTime() - 2 * 60_000) },
      { role: 'user', text: '??', createdAt: new Date(now.getTime() - 1 * 60_000) },
    ];
    expect(countRepeatedClientMessages(recent, now, 5)).toBe(3); // 2 prior + current
  });

  it('stops at the last assistant reply', () => {
    const recent: UrgentContextMessage[] = [
      { role: 'user', text: 'a', createdAt: new Date(now.getTime() - 3 * 60_000) },
      { role: 'assistant', text: 'b', createdAt: new Date(now.getTime() - 2 * 60_000) },
    ];
    expect(countRepeatedClientMessages(recent, now, 5)).toBe(1); // only the current one
  });

  it('repeated messages fire the urgent trigger', () => {
    const recent: UrgentContextMessage[] = [
      { role: 'user', text: 'a', createdAt: new Date(now.getTime() - 2 * 60_000) },
      { role: 'user', text: 'b', createdAt: new Date(now.getTime() - 1 * 60_000) },
    ];
    const r = detectUrgency({ ...base, text: 'ну что там?', recentMessages: recent, settings: settings({ urgentRepeatedMessagesCount: 3 }) });
    expect(r.urgent).toBe(true);
    expect(r.trigger).toBe('repeated_messages');
  });
});
