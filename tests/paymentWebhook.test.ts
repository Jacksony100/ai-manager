import { PaymentStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { handleYooKassaWebhook } from '../src/payments/yookassaWebhook';

describe('YooKassa webhook', () => {
  it('marks payment and lead paid, notifies client through business connection, and notifies admin', async () => {
    const sent: any[] = [];
    const paymentUpdates: any[] = [];
    const leadUpdates: any[] = [];
    let paymentStatus = 'pending';
    const prisma = {
      payment: {
        findUnique: vi.fn(async () => ({
          id: 'payment_db_1',
          leadId: 'lead_1',
          amountRub: 3000,
          status: paymentStatus,
          offer: { title: 'Аудит и разбор проекта' },
          lead: {
            id: 'lead_1',
            telegramChatId: '123',
            businessConnectionId: 'biz_123',
          },
        })),
        // Emulates the conditional claim: only a not-yet-succeeded row matches.
        updateMany: vi.fn(async (input: any) => {
          if (paymentStatus === 'succeeded') return { count: 0 };
          paymentStatus = 'succeeded';
          paymentUpdates.push(input);
          return { count: 1 };
        }),
      },
      lead: {
        update: vi.fn(async (input) => {
          leadUpdates.push(input);
          return input;
        }),
      },
      conversationMessage: { create: vi.fn(async () => ({})) },
      botEvent: { create: vi.fn(async () => ({})) },
    };
    const notifyPaymentSucceeded = vi.fn(async () => true);

    const result = await handleYooKassaWebhook(
      { event: 'payment.succeeded', object: { id: 'yk_1', status: 'succeeded', paid: true } },
      {
        prisma,
        telegramClient: {
          sendMessage: vi.fn(async (input) => {
            sent.push(input);
            return {};
          }),
        },
        notifyPaymentSucceeded,
      },
    );

    expect(result.handled).toBe(true);
    expect(paymentUpdates[0].data.status).toBe(PaymentStatus.succeeded);
    expect(leadUpdates[0].data.status).toBe('paid');
    expect(sent[0]).toMatchObject({ chatId: '123', businessConnectionId: 'biz_123' });
    expect(notifyPaymentSucceeded).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: 'lead_1', yookassaPaymentId: 'yk_1' }),
    );
  });
});
