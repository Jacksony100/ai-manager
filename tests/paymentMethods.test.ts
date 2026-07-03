import { describe, expect, it } from 'vitest';
import {
  availablePaymentMethods,
  PaymentSettingsSchema,
} from '../src/settings/settingsService';
import {
  detectChosenMethod,
  renderMethodsPhrase,
  renderPaymentDetails,
} from '../src/payments/paymentMethods';

function settings(overrides: Record<string, unknown> = {}) {
  return PaymentSettingsSchema.parse(overrides);
}

describe('availablePaymentMethods — depends on toggles + real config (spec §5, §15.6/7)', () => {
  it('offers YooKassa only when enabled AND configured', () => {
    const s = settings({ yookassaEnabled: true });
    expect(availablePaymentMethods(s, { yookassaConfigured: true }).yookassa).toBe(true);
    expect(availablePaymentMethods(s, { yookassaConfigured: false }).yookassa).toBe(false);
  });

  it('offers a bank transfer only with requisites filled', () => {
    const withReqs = settings({ bankTransferEnabled: true, bankAccount: '40817...', bankRecipientName: 'ИП ' });
    const withoutReqs = settings({ bankTransferEnabled: true });
    expect(availablePaymentMethods(withReqs, { yookassaConfigured: false }).bankTransfer).toBe(true);
    expect(availablePaymentMethods(withoutReqs, { yookassaConfigured: false }).bankTransfer).toBe(false);
  });

  it('offers SBP only with phone + recipient', () => {
    const s = settings({ sbpTransferEnabled: true, sbpPhone: '+79990000000', sbpRecipientName: 'менеджер И.' });
    expect(availablePaymentMethods(s, { yookassaConfigured: false }).sbp).toBe(true);
  });
});

describe('renderMethodsPhrase', () => {
  it('lists only the enabled methods', () => {
    const methods = { yookassa: true, bankTransfer: false, sbp: true, manualInvoice: true, any: true };
    const phrase = renderMethodsPhrase(methods);
    expect(phrase).toContain('ЮKassa');
    expect(phrase).toContain('СБП');
    expect(phrase).not.toContain('реквизит');
  });

  it('falls back to manual invoice when no online method is enabled', () => {
    const methods = { yookassa: false, bankTransfer: false, sbp: false, manualInvoice: true, any: true };
    expect(renderMethodsPhrase(methods)).toContain('менеджер');
  });
});

describe('detectChosenMethod', () => {
  const methods = { yookassa: true, bankTransfer: true, sbp: true, manualInvoice: true, any: true };
  it('reads the client choice from their message (spec §15.8)', () => {
    expect(detectChosenMethod('давайте ссылку юкасса', methods)).toBe('yookassa');
    expect(detectChosenMethod('оплачу по СБП', methods)).toBe('sbp_transfer');
    expect(detectChosenMethod('скиньте реквизиты для перевода', methods)).toBe('bank_transfer');
  });
});

describe('renderPaymentDetails', () => {
  it('renders SBP + bank requisites for the {payment_details} variable', () => {
    const s = settings({
      bankTransferEnabled: true, bankAccount: '40817810000000000001', bankRecipientName: 'ИП ', bankBik: '044525225',
      sbpTransferEnabled: true, sbpPhone: '+79990000000', sbpRecipientName: 'менеджер И.', sbpBankName: 'Т-Банк',
    });
    const methods = { yookassa: false, bankTransfer: true, sbp: true, manualInvoice: true, any: true };
    const details = renderPaymentDetails(s, methods);
    expect(details).toContain('СБП');
    expect(details).toContain('40817810000000000001');
    expect(details).toContain('044525225');
  });
});
