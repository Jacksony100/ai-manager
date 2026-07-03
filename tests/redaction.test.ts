import { describe, expect, it } from 'vitest';
import { luhnValid, redactText } from '../src/ingestion/redaction';

describe('redaction', () => {
  it('redacts phone, email and api keys at medium level', () => {
    const result = redactText(
      'Звони +7 999 123-45-67 или пиши client@mail.ru, ключ sk-abcdef0123456789ABCDEF',
      'medium',
    );
    expect(result.text).toContain('[PHONE]');
    expect(result.text).toContain('[EMAIL]');
    expect(result.text).toContain('[API_KEY]');
    expect(result.text).not.toContain('+7 999');
    expect(result.text).not.toContain('client@mail.ru');
    const types = result.findings.map((f) => f.type);
    expect(types).toContain('phone');
    expect(types).toContain('email');
    expect(types).toContain('token');
  });

  it('redacts payment links', () => {
    const result = redactText('Оплата тут: https://yookassa.ru/checkout/abc123', 'medium');
    expect(result.text).toContain('[PAYMENT_LINK]');
    expect(result.text).not.toContain('yookassa.ru/checkout');
  });

  it('redacts valid (Luhn) card numbers but leaves invalid digit runs', () => {
    expect(luhnValid('4111 1111 1111 1111')).toBe(true);
    const valid = redactText('карта 4111 1111 1111 1111', 'medium');
    expect(valid.text).toContain('[CARD]');

    expect(luhnValid('4111 1111 1111 1112')).toBe(false);
    const invalid = redactText('номер 4111 1111 1111 1112', 'medium');
    expect(invalid.text).not.toContain('[CARD]');
  });

  it('redacts JWTs and secrets even at low level', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456';
    const low = redactText(`token ${jwt}`, 'low');
    expect(low.text).toContain('[JWT]');

    const env = redactText('SECRET_TOKEN=hunter2superlongvalue', 'low');
    expect(env.text).toContain('[SECRET]');
    expect(env.text).not.toContain('hunter2superlongvalue');
  });

  it('does not redact phones at low level (secrets-only)', () => {
    const result = redactText('телефон +7 999 123-45-67', 'low');
    expect(result.text).toContain('+7 999');
    expect(result.text).not.toContain('[PHONE]');
  });

  it('redacts addresses only at high level', () => {
    const text = 'приезжай на ул. Ленина д. 5 кв. 10';
    expect(redactText(text, 'medium').text).toContain('Ленина');
    expect(redactText(text, 'high').text).toContain('[ADDRESS]');
  });
});
