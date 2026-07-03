import { describe, expect, it } from 'vitest';
import { detectUrgency, type UrgentContextMessage } from '../src/agent/urgentDetector';
import { UrgentSettingsSchema } from '../src/settings/settingsService';
import type { ClassificationResult } from '../src/agent/classifier';

const settings = UrgentSettingsSchema.parse({});
const classification: ClassificationResult = {
  intent: 'business_lead',
  confidence: 0.9,
  allowedTopic: true,
  shouldReply: true,
  requiresApproval: false,
  reason: '',
  suggestedDelayBucket: 'normal',
};
const now = new Date('2026-07-03T12:00:00.000Z');
const base = { classification, recentMessages: [] as UrgentContextMessage[], settings, now };

describe('urgentDetector — brief phrases (spec §10.6)', () => {
  it.each([
    ['я готов оплатить сейчас', 'urgent'],
    ['нам надо запустить завтра', 'urgent'],
    ['я заполнил бриф, когда смета', 'urgent'],
    ['отправил чек', 'urgent'],
    ['почему вы молчите', 'urgent'],
  ])('“%s” → %s', (text, severity) => {
    const r = detectUrgency({ ...base, text });
    expect(r.urgent).toBe(true);
    expect(r.severity).toBe(severity);
  });

  it.each([
    ['срочно позовите менеджера', 'human_request'],
    ['файл не открывается', 'system_error'],
    ['нужен договор сегодня', 'human_request'],
  ])('critical: “%s” → %s', (text, trigger) => {
    const r = detectUrgency({ ...base, text });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe(trigger);
    expect(r.shouldNotifyAdmin).toBe(true);
  });

  it('client who filled the brief and waits is a hot lead', () => {
    const r = detectUrgency({ ...base, text: 'заполнил бриф, жду оценку' });
    expect(r.trigger).toBe('hot_lead');
    expect(r.reason).toMatch(/бриф/i);
  });

  it('does not fire on "давайте позавтракаем" (no false завтра match)', () => {
    const r = detectUrgency({ ...base, text: 'давайте позавтракаем и обсудим сайт' });
    expect(r.trigger).not.toBe('deadline');
  });
});

describe('urgentDetector — false-positive guards (from adversarial review)', () => {
  it.each([
    'созвонимся завтра, обсудим не спеша',
    'я подумаю и напишу вам завтра',
    'давайте на днях как-нибудь встретимся',
  ])('soft-scheduling with "завтра/на днях" is NOT an urgent deadline: %s', (text) => {
    const r = detectUrgency({ ...base, text });
    expect(r.trigger).not.toBe('deadline');
  });

  it.each([
    'когда ответите на мой вопрос?',
    'интересно когда оценка недвижимости упадёт',
  ])('a bare "когда ..." question is NOT a filled-brief hot lead: %s', (text) => {
    const r = detectUrgency({ ...base, text });
    // Must not be misattributed as "клиент заполнил бриф".
    expect(r.reason).not.toMatch(/заполнил бриф/i);
  });

  it('a real launch deadline still fires: "надо запустить сегодня"', () => {
    const r = detectUrgency({ ...base, text: 'надо запустить сегодня, кровь из носу' });
    expect(r.severity).toBe('urgent');
    expect(r.trigger).toBe('deadline');
  });

  it('"чек-лист задач" does not fire a payment signal', () => {
    const r = detectUrgency({ ...base, text: 'посмотрю ваш чек-лист задач по проекту' });
    expect(r.trigger).not.toBe('hot_lead');
  });
});

describe('urgentDetector — final-hardening signals (08 spec §5)', () => {
  it('requisites / paid → hot lead', () => {
    expect(detectUrgency({ ...base, text: 'пришлите реквизиты для оплаты' }).trigger).toBe('hot_lead');
    expect(detectUrgency({ ...base, text: 'я уже оплатил, жду' }).trigger).toBe('hot_lead');
  });

  it('"недоволен" is a critical complaint', () => {
    const r = detectUrgency({ ...base, text: 'я очень недоволен качеством' });
    expect(r.severity).toBe('critical');
    expect(r.trigger).toBe('complaint');
  });

  it('"бот тупит" / broken → warning', () => {
    expect(detectUrgency({ ...base, text: 'ваш бот тупит и не отвечает' }).severity).toBe('warning');
    expect(detectUrgency({ ...base, text: 'у меня сайт не работает' }).severity).toBe('warning');
  });

  it('cancellation → warning', () => {
    const r = detectUrgency({ ...base, text: 'мы передумали, хотим отменить заказ' });
    expect(r.severity).toBe('warning');
  });

  it('important client → warning vip', () => {
    const r = detectUrgency({ ...base, text: 'учтите, мы важный клиент' });
    expect(r.trigger).toBe('vip');
  });
});
