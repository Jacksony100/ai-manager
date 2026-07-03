import { randomUUID } from 'node:crypto';
import { LeadStatus, OfferStatus, PaymentStatus } from '@prisma/client';
import { env, isYooKassaConfigured } from '../config/env';
import { prisma as defaultPrisma, isPrismaUniqueViolation } from '../db/prisma';
import { getProduct, PRODUCTS } from '../agent/offerEngine';
import type { PayableProduct } from '../catalog/catalogService';
import {
  createYooKassaPayment,
  type YooKassaPayment,
  type YooKassaPaymentRequest,
} from './yookassaClient';

/** Resolve a legacy PRODUCTS code into the unified payable shape (or null). */
function legacyPayable(code: string): PayableProduct | null {
  if (!(code in PRODUCTS)) return null;
  const p = getProduct(code as keyof typeof PRODUCTS);
  return { code, title: p.title, amountRub: p.amount, currency: p.currency, description: p.description };
}

export interface CreatedPayment {
  paymentId: string;
  confirmationUrl: string;
  amountRub: number;
  productTitle: string;
}

export function rubToAmountValue(amountRub: number): string {
  return amountRub.toFixed(2);
}

export function buildYooKassaPaymentPayload(input: {
  leadId: string;
  offerId: string;
  productTitle: string;
  amountRub: number;
  returnUrl?: string;
}): YooKassaPaymentRequest {
  return {
    amount: {
      value: rubToAmountValue(input.amountRub),
      currency: 'RUB',
    },
    capture: true,
    confirmation: {
      type: 'redirect',
      return_url: input.returnUrl ?? env.YOOKASSA_RETURN_URL,
    },
    description: input.productTitle.slice(0, 120),
    metadata: {
      leadId: input.leadId,
      offerId: input.offerId,
    },
  };
}

function mapPaymentStatus(payment: YooKassaPayment): PaymentStatus {
  if (payment.status === 'succeeded' && payment.paid) return PaymentStatus.succeeded;
  if (payment.status === 'waiting_for_capture') return PaymentStatus.waiting_for_capture;
  if (payment.status === 'canceled') return PaymentStatus.canceled;
  if (payment.status === 'pending') return PaymentStatus.pending;
  return PaymentStatus.failed;
}

export async function createPaymentForLead(
  leadId: string,
  productCode: string,
  deps: {
    prisma?: any;
    createPayment?: typeof createYooKassaPayment;
    idempotenceKey?: string;
    mode?: 'mock' | 'yookassa';
    /** Explicit payable (catalog service) — overrides legacy PRODUCTS lookup. */
    product?: PayableProduct;
  } = {},
): Promise<CreatedPayment> {
  const prisma = deps.prisma ?? defaultPrisma;
  const product = deps.product ?? legacyPayable(productCode);
  if (!product) {
    throw new Error(`Unknown product "${productCode}" (not a catalog service or legacy product)`);
  }
  const effectiveCode = product.code;
  const mode = deps.mode ?? env.PAYMENTS_MODE;

  // Idempotency: reuse an active pending payment for this lead + product instead
  // of minting a new link on every payment_ready message or BullMQ job retry.
  const reusable = await prisma.payment.findFirst({
    where: {
      leadId,
      status: { in: [PaymentStatus.pending, PaymentStatus.waiting_for_capture] },
      offer: { is: { productCode: effectiveCode } },
    },
    include: { offer: true },
    orderBy: { createdAt: 'desc' },
  });
  if (reusable?.confirmationUrl) {
    return {
      paymentId: reusable.yookassaPaymentId ?? reusable.id,
      confirmationUrl: reusable.confirmationUrl,
      amountRub: reusable.amountRub,
      productTitle: reusable.offer?.title ?? product.title,
    };
  }

  if (mode === 'yookassa' && !isYooKassaConfigured() && !deps.createPayment) {
    throw new Error('YooKassa is not configured (set PAYMENTS_MODE=mock for local tests)');
  }

  let paymentId: string;
  let confirmationUrl: string;
  let amountValue: string;
  let currency: string;
  let status: PaymentStatus;
  let rawJson: unknown;
  let offerId: string;
  // Set in the yookassa branch; the intent is flipped to 'succeeded' only AFTER
  // the local Payment row is persisted (see below), so a crash in between leaves
  // it 'created' and the retry reuses the same idempotence key.
  let intentToFinalize: { id: string } | null = null;

  if (mode === 'mock' && !deps.createPayment) {
    // Local fake payment: no network call → no outbox needed.
    const offer = await prisma.offer.create({
      data: {
        leadId,
        productCode: effectiveCode,
        title: product.title,
        amountRub: product.amountRub,
        currency: product.currency,
        description: product.description,
        status: OfferStatus.payment_created,
      },
    });
    offerId = offer.id;
    paymentId = `mock_${randomUUID()}`;
    confirmationUrl = `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/payments/mock/${paymentId}/pay`;
    amountValue = rubToAmountValue(product.amountRub);
    currency = product.currency;
    status = PaymentStatus.pending;
    rawJson = { mock: true, productCode: effectiveCode };
  } else {
    // Payment outbox: persist the idempotence key BEFORE the external call. If
    // the process dies after YooKassa created the payment but before we saved
    // it, the retry finds the pending intent and replays the SAME key — YooKassa
    // then returns the already-created payment instead of minting a second one.
    const findOpenIntent = () =>
      prisma.paymentIntent.findFirst({
        where: { leadId, productCode: effectiveCode, status: 'created' },
        orderBy: { createdAt: 'desc' },
      });

    let intent = await findOpenIntent();

    if (!intent) {
      const offer = await prisma.offer.create({
        data: {
          leadId,
          productCode: effectiveCode,
          title: product.title,
          amountRub: product.amountRub,
          currency: product.currency,
          description: product.description,
          status: OfferStatus.payment_created,
        },
      });
      try {
        intent = await prisma.paymentIntent.create({
          data: {
            leadId,
            offerId: offer.id,
            productCode: effectiveCode,
            idempotenceKey: deps.idempotenceKey ?? randomUUID(),
            status: 'created',
          },
        });
      } catch (error) {
        // A partial unique index (leadId, productCode) WHERE status='created'
        // means a concurrent job already opened an intent — reuse it so two
        // parallel jobs cannot mint two real YooKassa payments.
        if (!isPrismaUniqueViolation(error)) throw error;
        intent = await findOpenIntent();
        if (!intent) throw error;
      }
    }
    offerId = intent.offerId as string;
    intentToFinalize = { id: intent.id };

    const body = buildYooKassaPaymentPayload({
      leadId,
      offerId,
      productTitle: product.title,
      amountRub: product.amountRub,
    });
    const createPayment = deps.createPayment ?? createYooKassaPayment;
    let yookassaPayment: YooKassaPayment;
    try {
      yookassaPayment = await createPayment(body, intent.idempotenceKey);
    } catch (error) {
      // Keep the intent 'created' so the retry reuses the same idempotence key.
      await prisma.paymentIntent
        .update({
          where: { id: intent.id },
          data: { lastError: error instanceof Error ? error.message : String(error) },
        })
        .catch(() => undefined);
      throw error;
    }
    const url = yookassaPayment.confirmation?.confirmation_url;
    if (!url) {
      await prisma.paymentIntent
        .update({
          where: { id: intent.id },
          data: { lastError: 'no confirmation_url in YooKassa response' },
        })
        .catch(() => undefined);
      throw new Error('YooKassa did not return confirmation_url');
    }
    paymentId = yookassaPayment.id;
    confirmationUrl = url;
    amountValue = yookassaPayment.amount.value;
    currency = yookassaPayment.amount.currency;
    status = mapPaymentStatus(yookassaPayment);
    rawJson = yookassaPayment;
  }

  await prisma.payment.create({
    data: {
      leadId,
      offerId,
      yookassaPaymentId: paymentId,
      amountValue,
      amountRub: product.amountRub,
      currency,
      status,
      confirmationUrl,
      rawJson: rawJson as any,
    },
  });

  // Flip the intent to 'succeeded' only now that the Payment row is persisted.
  // Doing it earlier would let a crash-in-between leave a 'succeeded' intent
  // with no Payment, so the retry would open a NEW intent+key and mint a second
  // real payment — reopening the exact window the outbox exists to close.
  if (intentToFinalize) {
    await prisma.paymentIntent.update({
      where: { id: intentToFinalize.id },
      data: { status: 'succeeded', yookassaPaymentId: paymentId, lastError: null },
    });
  }

  await prisma.lead.update({
    where: { id: leadId },
    data: { status: LeadStatus.payment_sent },
  });

  return { paymentId, confirmationUrl, amountRub: product.amountRub, productTitle: product.title };
}

export function buildPaymentLinkMessage(payment: CreatedPayment): string {
  return [
    `Ок, тогда логично начать с этого шага — «${payment.productTitle}». Оплата здесь за первичный разбор/структуру, чтобы нормально зафиксировать задачу и не гадать на словах.`,
    '',
    `Оплата: ${payment.amountRub} ₽`,
    `Ссылка на оплату: ${payment.confirmationUrl}`,
    '',
    'После оплаты всё вижу и передаю вводные менеджеру.',
  ].join('\n');
}
