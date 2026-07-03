import { describe, expect, it } from 'vitest';
import {
  formatServicePrice,
  payableAmount,
  resolvePayableProduct,
} from '../src/catalog/catalogService';

// Pure helpers — no DB. `resolvePayableProduct` legacy path resolves from the
// in-memory PRODUCTS ladder; catalog (slug) resolution needs a DB and is not
// exercised here.

const base = {
  priceFrom: null as number | null,
  priceTo: null as number | null,
  fixedPrice: null as number | null,
  isAuditFree: false,
};

describe('formatServicePrice', () => {
  it('formats free / from / fixed / range / custom', () => {
    expect(formatServicePrice({ ...base, priceType: 'free' as const })).toBe('бесплатно');
    expect(formatServicePrice({ ...base, priceType: 'from' as const, priceFrom: 20000 })).toBe('от 20 000 ₽');
    expect(formatServicePrice({ ...base, priceType: 'fixed' as const, fixedPrice: 3000 })).toBe('3 000 ₽');
    expect(formatServicePrice({ ...base, priceType: 'range' as const, priceFrom: 20000, priceTo: 45000 })).toBe('20 000–45 000 ₽');
    expect(formatServicePrice({ ...base, priceType: 'custom' as const })).toBe('по запросу');
    expect(formatServicePrice({ ...base, priceType: 'from' as const, isAuditFree: true })).toBe('бесплатно');
  });
});

describe('payableAmount', () => {
  it('returns a positive amount for chargeable services and null otherwise', () => {
    expect(payableAmount({ ...base, priceType: 'from' as const, priceFrom: 20000 })).toBe(20000);
    expect(payableAmount({ ...base, priceType: 'fixed' as const, fixedPrice: 3000 })).toBe(3000);
    expect(payableAmount({ ...base, priceType: 'free' as const })).toBeNull();
    expect(payableAmount({ ...base, priceType: 'custom' as const })).toBeNull();
    expect(payableAmount({ ...base, priceType: 'from' as const, isAuditFree: true })).toBeNull();
  });
});

describe('resolvePayableProduct — legacy ladder + regression', () => {
  it('resolves the legacy paid-step codes', async () => {
    const audit = await resolvePayableProduct('audit_3000');
    expect(audit).not.toBeNull();
    expect(audit?.amountRub).toBe(3000);
  });

  it('spec §15.1: an old "cheats" code is not a payable offer', async () => {
    // Neither a legacy product nor (in a clean catalog) a service → null. The
    // regression guarantee: old irrelevant offers can never be charged.
    expect(await resolvePayableProduct('cheats')).toBeNull();
    expect(await resolvePayableProduct('читы_500')).toBeNull();
  });
});
