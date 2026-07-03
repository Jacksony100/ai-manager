import type { PaymentMethod } from '@prisma/client';
import { type AvailablePaymentMethods, type PaymentSettings } from '../settings/settingsService';

/**
 * Rendering + detection helpers for the payment-method step (spec §5). Which
 * methods are offered comes from availablePaymentMethods(); this module turns
 * that into client-facing text and reads the client's choice back.
 */

export function renderBankDetails(s: PaymentSettings): string {
  const rows: Array<[string, string | undefined]> = [
    ['Получатель', s.bankRecipientName],
    ['Банк', s.bankName],
    ['Счёт', s.bankAccount],
    ['БИК', s.bankBik],
    ['Корр. счёт', s.bankCorrespondentAccount],
    ['ИНН', s.inn],
    ['ОГРН/ОГРНИП', s.ogrnOrOgrnip],
  ];
  return rows
    .filter(([, v]) => v && v.trim())
    .map(([label, v]) => `${label}: ${v}`)
    .join('\n');
}

export function renderSbpDetails(s: PaymentSettings): string {
  const rows: Array<[string, string | undefined]> = [
    ['СБП, телефон', s.sbpPhone],
    ['Банк', s.sbpBankName],
    ['Получатель', s.sbpRecipientName],
  ];
  return rows
    .filter(([, v]) => v && v.trim())
    .map(([label, v]) => `${label}: ${v}`)
    .join('\n');
}

/** Combined requisites block for the "{payment_details}" template variable. */
export function renderPaymentDetails(s: PaymentSettings, methods: AvailablePaymentMethods): string {
  const blocks: string[] = [];
  if (methods.sbp) {
    const sbp = renderSbpDetails(s);
    if (sbp) blocks.push(`Перевод по СБП:\n${sbp}`);
  }
  if (methods.bankTransfer) {
    const bank = renderBankDetails(s);
    if (bank) blocks.push(`Реквизиты для перевода:\n${bank}`);
  }
  return blocks.join('\n\n');
}

/** Human phrase of the available methods for the payment question. */
export function renderMethodsPhrase(methods: AvailablePaymentMethods): string {
  const parts: string[] = [];
  if (methods.yookassa) parts.push('ссылкой ЮKassa');
  if (methods.sbp) parts.push('переводом по СБП');
  if (methods.bankTransfer) parts.push('переводом по реквизитам');
  if (parts.length === 0 && methods.manualInvoice) parts.push('я передам менеджеру, и он выставит счёт');
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} или ${parts[parts.length - 1]}`;
}

/** Read the client's chosen method from their message, limited to enabled ones. */
export function detectChosenMethod(
  text: string,
  methods: AvailablePaymentMethods,
): PaymentMethod | null {
  const lower = text.toLowerCase();
  if (methods.yookassa && /юkassa|юкасса|yookassa|ссылк|картой|онлайн|эквайринг/i.test(lower)) return 'yookassa';
  if (methods.sbp && /сбп|\bспб\b|по номеру|телефон/i.test(lower)) return 'sbp_transfer';
  if (methods.bankTransfer && /перевод|реквизит|сч[её]т|расчётн|расчетн/i.test(lower)) return 'bank_transfer';
  // Generic "перевод" with only one transfer type enabled.
  if (/перевод|реквизит/i.test(lower)) {
    if (methods.sbp && !methods.bankTransfer) return 'sbp_transfer';
    if (methods.bankTransfer && !methods.sbp) return 'bank_transfer';
  }
  return null;
}
