import { describe, expect, it } from 'vitest';
import { sanitizeClientMessage } from '../src/agent/clientMessageStyleGuard';

describe('clientMessageStyleGuard (spec §2, §14)', () => {
  it('replaces long / medium dashes with a plain hyphen', () => {
    const out = sanitizeClientMessage('Смета — это ориентир, а не финальная цена – примерно так.');
    expect(out).not.toMatch(/[—–]/);
    expect(out).toContain('Смета - это ориентир');
  });

  it('removes markdown bold / italic markers but keeps the text', () => {
    const out = sanitizeClientMessage('Это **важно** и _нужно_ сделать *аккуратно*.');
    expect(out).not.toContain('**');
    expect(out).not.toContain('*');
    expect(out).toContain('важно');
    expect(out).toContain('аккуратно');
  });

  it('drops decorative divider lines', () => {
    const out = sanitizeClientMessage('Первый блок\n***\nВторой блок\n-----\nТретий');
    expect(out).toContain('Первый блок');
    expect(out).toContain('Второй блок');
    expect(out).toContain('Третий');
    expect(out).not.toMatch(/^\s*[-*]{3,}\s*$/m);
  });

  it('flattens markdown tables (never sends a table to a client)', () => {
    const table = '| Этап | Цена |\n| --- | --- |\n| Дизайн | 20000 |\n| Разработка | 50000 |';
    const out = sanitizeClientMessage(table);
    expect(out).not.toContain('---');
    expect(out).not.toMatch(/\|\s*---/);
    expect(out).toContain('Дизайн - 20000');
    expect(out).toContain('Разработка - 50000');
  });

  it('does NOT break links', () => {
    const out = sanitizeClientMessage('Портфолио: https://example.com/ и https://sub-domain.example.com/path');
    expect(out).toContain('https://example.com/');
    expect(out).toContain('https://sub-domain.example.com/path');
  });

  it('does NOT break sums, dates or ranges', () => {
    const out = sanitizeClientMessage('Бюджет 300 000 ₽, запуск 1 сентября, срок 10-15 дней.');
    expect(out).toContain('300 000 ₽');
    expect(out).toContain('1 сентября');
    expect(out).toContain('10-15 дней');
  });

  it('keeps normal Russian text intact', () => {
    const text = 'Здравствуйте. Подскажите, пожалуйста, какая у вас ниша?';
    expect(sanitizeClientMessage(text)).toBe(text);
  });

  it('respects toggles (long dash off keeps the dash)', () => {
    const out = sanitizeClientMessage('Смета — ориентир', { noLongDash: false });
    expect(out).toContain('—');
  });
});
