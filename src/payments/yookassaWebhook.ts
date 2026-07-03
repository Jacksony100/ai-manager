import { LeadStatus, MessageRole, PaymentStatus } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env, isYooKassaConfigured } from '../config/env';
import { prisma as defaultPrisma } from '../db/prisma';
import { telegramClient as defaultTelegramClient } from '../telegram/telegramClient';
import { getYooKassaPayment } from './yookassaClient';
import { notifyPaymentSucceeded } from '../admin/adminNotifier';

export interface YooKassaWebhookNotification {
  event?: string;
  object?: {
    id?: string;
    status?: string;
    paid?: boolean;
    [key: string]: unknown;
  };
}

interface PaymentWebhookDeps {
  prisma?: any;
  telegramClient?: Pick<typeof defaultTelegramClient, 'sendMessage'>;
  notifyPaymentSucceeded?: typeof notifyPaymentSucceeded;
  /** Re-verify the payment with YooKassa before marking paid. */
  verifyPayment?: (paymentId: string) => Promise<{ status: string; paid: boolean }>;
}

export async function handleYooKassaWebhook(
  notification: YooKassaWebhookNotification,
  deps: PaymentWebhookDeps = {},
): Promise<{ handled: boolean; paymentId?: string; alreadyProcessed?: boolean }> {
  const paymentId = notification.object?.id;
  if (!paymentId || notification.event !== 'payment.succeeded') {
    return { handled: false };
  }

  const prisma = deps.prisma ?? defaultPrisma;
  const telegramClient = deps.telegramClient ?? defaultTelegramClient;
  const notify = deps.notifyPaymentSucceeded ?? notifyPaymentSucceeded;

  const payment = await prisma.payment.findUnique({
    where: { yookassaPaymentId: paymentId },
    include: { lead: true, offer: true },
  });

  if (!payment) {
    await prisma.botEvent.create({
      data: {
        type: 'yookassa_unknown_payment',
        payload: notification as any,
      },
    });
    return { handled: false, paymentId };
  }

  // Idempotent: a duplicate succeeded webhook must not re-notify the client/admin.
  if (payment.status === PaymentStatus.succeeded) {
    return { handled: true, paymentId, alreadyProcessed: true };
  }

  // MVP validation: when running against the live API, re-verify the payment
  // status directly with YooKassa so a spoofed webhook cannot mark a lead paid.
  const verifyPayment =
    deps.verifyPayment ??
    (env.PAYMENTS_MODE === 'yookassa' && isYooKassaConfigured()
      ? (id: string) => getYooKassaPayment(id)
      : null);
  if (verifyPayment) {
    try {
      const verified = await verifyPayment(paymentId);
      if (!(verified.status === 'succeeded' && verified.paid)) {
        await prisma.botEvent.create({
          data: {
            leadId: payment.leadId,
            type: 'yookassa_verification_mismatch',
            payload: { paymentId, status: verified.status },
          },
        });
        return { handled: false, paymentId };
      }
    } catch {
      await prisma.botEvent.create({
        data: { leadId: payment.leadId, type: 'yookassa_verification_error', payload: { paymentId } },
      });
      return { handled: false, paymentId };
    }
  }

  // Atomic claim: two concurrent `payment.succeeded` webhooks both pass the
  // status read above, but only one conditional update observes count=1 — the
  // loser returns alreadyProcessed and never re-notifies the client/admin.
  const claimed = await prisma.payment.updateMany({
    where: { id: payment.id, status: { not: PaymentStatus.succeeded } },
    data: {
      status: PaymentStatus.succeeded,
      paidAt: new Date(),
      rawJson: notification.object as any,
    },
  });
  if (claimed.count !== 1) {
    return { handled: true, paymentId, alreadyProcessed: true };
  }

  await prisma.lead.update({
    where: { id: payment.leadId },
    data: { status: LeadStatus.paid },
  });

  const clientText =
    'Оплата прошла, всё ок. Передал менеджеру вводные и статус оплаты, он подключится к следующему шагу.';
  if (payment.lead.businessConnectionId) {
    await telegramClient.sendMessage({
      chatId: payment.lead.telegramChatId,
      text: clientText,
      businessConnectionId: payment.lead.businessConnectionId,
    });
    await prisma.conversationMessage.create({
      data: {
        leadId: payment.leadId,
        role: MessageRole.assistant,
        text: clientText,
        chatId: payment.lead.telegramChatId,
        businessConnectionId: payment.lead.businessConnectionId,
      },
    });
  }

  await notify({
    leadId: payment.leadId,
    productTitle: payment.offer?.title ?? 'оплата',
    amountRub: payment.amountRub,
    yookassaPaymentId: paymentId,
  });

  await prisma.botEvent.create({
    data: {
      leadId: payment.leadId,
      type: 'payment_succeeded',
      payload: { paymentId, amountRub: payment.amountRub },
    },
  });

  return { handled: true, paymentId };
}

export async function yookassaWebhookRoutes(app: FastifyInstance): Promise<void> {
  async function route(req: FastifyRequest, reply: FastifyReply) {
    const result = await handleYooKassaWebhook(req.body as YooKassaWebhookNotification);
    return reply.code(200).send({ ok: true, ...result });
  }

  app.post('/payments/yookassa/webhook', route);
  app.post('/yookassa/webhook', route);

  // Mock payment confirmation — only registered when PAYMENTS_MODE=mock, so the
  // fake "pay" endpoint never exists in a YooKassa deployment.
  if (env.PAYMENTS_MODE === 'mock') {
    async function mockSucceedById(paymentId: string | undefined, reply: FastifyReply) {
      if (!paymentId) return reply.code(400).send({ ok: false, error: 'paymentId required' });
      const result = await handleYooKassaWebhook({
        event: 'payment.succeeded',
        object: { id: paymentId, status: 'succeeded', paid: true },
      });
      return reply.code(200).send({ ok: true, mock: true, ...result });
    }
    // Path form — used by the confirmation URL the client "opens".
    app.get('/payments/mock/:paymentId/pay', (req: FastifyRequest, reply: FastifyReply) =>
      mockSucceedById((req.params as { paymentId?: string }).paymentId, reply),
    );
    app.post('/payments/mock/:paymentId/succeed', (req: FastifyRequest, reply: FastifyReply) =>
      mockSucceedById((req.params as { paymentId?: string }).paymentId, reply),
    );
    // Body form — `POST /payments/mock/succeed {"paymentId":"..."}` (E2E playbook).
    app.post('/payments/mock/succeed', (req: FastifyRequest, reply: FastifyReply) =>
      mockSucceedById((req.body as { paymentId?: string } | undefined)?.paymentId, reply),
    );
  }
}
