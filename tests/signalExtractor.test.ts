import { describe, expect, it } from 'vitest';
import { parseBudget } from '../src/agent/signals/budgetParser';
import { parseDeadline } from '../src/agent/signals/deadlineParser';
import { detectObjections } from '../src/agent/signals/objectionDetector';
import { detectBuyingSignals } from '../src/agent/signals/buyingSignalDetector';
import { extractLeadSignals } from '../src/agent/signals/signalExtractor';

describe('parseBudget (roadmap §3)', () => {
  it('parses «20к» as 20000 (point)', () => {
    const b = parseBudget('бюджет около 20к');
    expect(b?.min).toBe(20_000);
    expect(b?.max).toBe(20_000);
  });

  it('parses a plain «100 000»', () => {
    expect(parseBudget('готов вложить 100 000')?.max).toBe(100_000);
  });

  it('parses a range «50-100к»', () => {
    const b = parseBudget('думаю про 50-100к');
    expect(b?.min).toBe(50_000);
    expect(b?.max).toBe(100_000);
  });

  it('parses «от 50 до 100 тысяч»', () => {
    const b = parseBudget('бюджет от 50 до 100 тысяч');
    expect(b?.min).toBe(50_000);
    expect(b?.max).toBe(100_000);
  });

  it('parses a bound «до 300к»', () => {
    const b = parseBudget('хочу уложиться до 300к');
    expect(b?.max).toBe(300_000);
    expect(b?.min).toBeUndefined();
  });

  it('parses «млн» as millions', () => {
    expect(parseBudget('бюджет 1 млн')?.max).toBe(1_000_000);
  });

  it('returns undefined when there is no money cue', () => {
    expect(parseBudget('нужен сайт для кофейни на 5 страниц')).toBeUndefined();
  });

  it('does NOT read a bare calendar year as a budget (review fix)', () => {
    expect(parseBudget('хотим сделать всё до 2025 года')).toBeUndefined();
    expect(parseBudget('запуск от 2025, потом развиваемся')).toBeUndefined();
  });

  it('does NOT read a client/count number as a budget (review fix)', () => {
    expect(parseBudget('нужно до 1500 клиентов в месяц')).toBeUndefined();
    expect(parseBudget('база от 3000 подписчиков')).toBeUndefined();
  });
});

describe('parseDeadline (roadmap §3)', () => {
  it('flags «срочно» as high', () => {
    expect(parseDeadline('нужно срочно')?.urgency).toBe('high');
  });

  it('bare «завтра» is medium, «завтра запуск» is high', () => {
    expect(parseDeadline('можно завтра?')?.urgency).toBe('medium');
    expect(parseDeadline('завтра запуск, надо успеть')?.urgency).toBe('high');
  });

  it('«не горит» is low', () => {
    expect(parseDeadline('время есть, не горит')?.urgency).toBe('low');
  });

  it('returns undefined without timing words', () => {
    expect(parseDeadline('нужен сайт для доставки')).toBeUndefined();
  });
});

describe('detectObjections / detectBuyingSignals (roadmap §3, §6)', () => {
  it('detects «дорого» and «подумаю»', () => {
    expect(detectObjections('дороговато, я подумаю')).toEqual(expect.arrayContaining(['expensive', 'thinking']));
  });

  it('detects price + ready-to-start buying signals', () => {
    expect(detectBuyingSignals('сколько стоит? готов начать')).toEqual(
      expect.arrayContaining(['asks_price', 'ready_to_start']),
    );
  });

  it('honors hasBrief / hasReceipt flags', () => {
    expect(detectBuyingSignals('', { hasBrief: true })).toContain('sent_brief');
    expect(detectBuyingSignals('', { hasReceipt: true })).toContain('sent_receipt');
  });
});

describe('extractLeadSignals', () => {
  it('assembles a validated signal bundle for a rich message', () => {
    const s = extractLeadSignals({
      text: 'Нужен сайт для доставки еды, заявки в телегу. Бюджет до 150к, надо к концу месяца. Сколько стоит?',
      intent: 'price_question',
    });
    expect(s.serviceSignals).toEqual(expect.arrayContaining(['website']));
    expect(s.budget?.max).toBe(150_000);
    expect(s.deadline?.urgency).toBe('medium');
    expect(s.buyingSignals).toContain('asks_price');
    expect(s.missingFields).not.toContain('budget'); // budget was given
    expect(s.missingFields).not.toContain('niche'); // «доставки» is a niche cue
  });

  it('reports missing qualification fields, minus what the profile already knows', () => {
    const bare = extractLeadSignals({ text: 'привет, нужен сайт', intent: 'business_lead' });
    expect(bare.missingFields).toEqual(expect.arrayContaining(['budget', 'deadline']));

    const known = extractLeadSignals({ text: 'привет, нужен сайт', intent: 'business_lead', knownFields: ['budget', 'deadline'] });
    expect(known.missingFields).not.toContain('budget');
    expect(known.missingFields).not.toContain('deadline');
  });

  it('surfaces risk signals (identity / legal)', () => {
    expect(extractLeadSignals({ text: 'а ты бот?', intent: 'identity_sensitive' }).riskSignals).toContain('identity_question');
    expect(extractLeadSignals({ text: 'пришлите договор и NDA', intent: 'business_lead' }).riskSignals).toContain('legal');
  });
});
