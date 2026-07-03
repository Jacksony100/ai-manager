import { PaymentStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { createPaymentForLead } from '../src/payments/paymentService';
import { handleYooKassaWebhook } from '../src/payments/yookassaWebhook';

function makePaymentPrisma() {
  const offers: any[] = [];
  const payments: any[] = [];
  const leadUpdates: any[] = [];
  const intents: any[] = [];

  return {
    offers,
    payments,
    leadUpdates,
    intents,
    offer: {
      create: vi.fn(async ({ data }: any) => {
        const offer = { id: `offer_${offers.length + 1}`, ...data };
        offers.push(offer);
        return offer;
      }),
    },
    paymentIntent: {
      findFirst: vi.fn(async ({ where }: any) =>
        [...intents]
          .reverse()
          .find(
            (intent) =>
              intent.leadId === where.leadId &&
              intent.productCode === where.productCode &&
              intent.status === where.status,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: any) => {
        const intent = { id: `intent_${intents.length + 1}`, ...data };
        intents.push(intent);
        return intent;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const intent = intents.find((item) => item.id === where.id);
        if (intent) Object.assign(intent, data);
        return intent;
      }),
    },
    payment: {
      findFirst: vi.fn(async ({ where }: any) => {
        const statuses = where.status?.in ?? [];
        const wantProduct = where.offer?.is?.productCode;
        return (
          payments.find(
            (p) =>
              p.leadId === where.leadId &&
              statuses.includes(p.status) &&
              offers.find((o) => o.id === p.offerId)?.productCode === wantProduct,
          ) ?? null
        );
      }),
      create: vi.fn(async ({ data }: any) => {
        const payment = { id: `pay_${payments.length + 1}`, ...data };
        payments.push(payment);
        return payment;
      }),
    },
    lead: {
      update: vi.fn(async (input: any) => {
        leadUpdates.push(input);
        return input;
      }),
    },
  };
}

describe('payments — mock mode', () => {
  it('creates a pending payment with a local confirmation URL (no network)', async () => {
    const prisma = makePaymentPrisma();
    const result = await createPaymentForLead('lead_1', 'audit_3000', { prisma, mode: 'mock' });

    expect(result.confirmationUrl).toContain('/payments/mock/');
    expect(result.amountRub).toBe(3000);
    expect(prisma.payments).toHaveLength(1);
    expect(prisma.payments[0].status).toBe(PaymentStatus.pending);
  });

  it('reuses an active pending payment instead of creating a duplicate', async () => {
    const prisma = makePaymentPrisma();
    const first = await createPaymentForLead('lead_1', 'audit_3000', { prisma, mode: 'mock' });
    const second = await createPaymentForLead('lead_1', 'audit_3000', { prisma, mode: 'mock' });

    expect(second.confirmationUrl).toBe(first.confirmationUrl);
    expect(prisma.payments).toHaveLength(1);
    expect(prisma.offers).toHaveLength(1);
  });
});

describe('payments — intent outbox (yookassa mode)', () => {
  const yookassaResponse = {
    id: 'yk_1',
    status: 'pending',
    paid: false,
    amount: { value: '3000.00', currency: 'RUB' },
    confirmation: { confirmation_url: 'https://yookassa.example/pay/yk_1' },
  } as any;

  it('persists the idempotence key BEFORE the external call and reuses it on retry', async () => {
    const prisma = makePaymentPrisma();
    const seenKeys: string[] = [];
    const createPayment = vi.fn(async (_body: any, key: string) => {
      seenKeys.push(key);
      if (seenKeys.length === 1) throw new Error('network down');
      return yookassaResponse;
    });

    await expect(
      createPaymentForLead('lead_1', 'audit_3000', { prisma, mode: 'yookassa', createPayment }),
    ).rejects.toThrow('network down');

    // The intent survived the crash with the key already persisted.
    expect(prisma.intents).toHaveLength(1);
    expect(prisma.intents[0].status).toBe('created');
    expect(prisma.intents[0].lastError).toContain('network down');

    const result = await createPaymentForLead('lead_1', 'audit_3000', {
      prisma,
      mode: 'yookassa',
      createPayment,
    });

    // Retry replayed the SAME idempotence key — YooKassa cannot mint a 2nd payment.
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[1]).toBe(seenKeys[0]);
    // And no duplicate offer/intent rows appeared.
    expect(prisma.offers).toHaveLength(1);
    expect(prisma.intents).toHaveLength(1);
    expect(prisma.intents[0]).toMatchObject({ status: 'succeeded', yookassaPaymentId: 'yk_1' });
    expect(result.confirmationUrl).toBe('https://yookassa.example/pay/yk_1');
    expect(prisma.payments).toHaveLength(1);
  });

  it('reuses a concurrently-opened intent on partial-unique conflict (P2002)', async () => {
    const prisma = makePaymentPrisma();
    const existing = {
      id: 'intent_existing',
      leadId: 'lead_1',
      offerId: 'offer_x',
      productCode: 'audit_3000',
      idempotenceKey: 'key-existing',
      status: 'created',
    };
    let findCalls = 0;
    prisma.paymentIntent.findFirst = vi.fn(async () => (findCalls++ === 0 ? null : existing));
    prisma.paymentIntent.create = vi.fn(async () => {
      const error = new Error('unique violation') as Error & { code: string };
      error.code = 'P2002';
      throw error;
    });
    const seenKeys: string[] = [];
    const createPayment = vi.fn(async (_body: any, key: string) => {
      seenKeys.push(key);
      return yookassaResponse;
    });

    const result = await createPaymentForLead('lead_1', 'audit_3000', {
      prisma,
      mode: 'yookassa',
      createPayment,
    });

    // The racing job's key is reused — no second YooKassa payment with a new key.
    expect(seenKeys).toEqual(['key-existing']);
    expect(result.confirmationUrl).toBe('https://yookassa.example/pay/yk_1');
  });

  it('a fresh purchase after success gets a NEW idempotence key', async () => {
    const prisma = makePaymentPrisma();
    const seenKeys: string[] = [];
    const createPayment = vi.fn(async (_body: any, key: string) => {
      seenKeys.push(key);
      return { ...yookassaResponse, id: `yk_${seenKeys.length}` };
    });

    await createPaymentForLead('lead_1', 'audit_3000', { prisma, mode: 'yookassa', createPayment });
    // Mark the first payment as no longer reusable (e.g. canceled).
    prisma.payments[0].status = PaymentStatus.canceled;

    await createPaymentForLead('lead_1', 'audit_3000', { prisma, mode: 'yookassa', createPayment });

    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[1]).not.toBe(seenKeys[0]);
    expect(prisma.intents).toHaveLength(2);
  });
});

describe('payments — webhook idempotency', () => {
  it('processes a succeeded webhook once and ignores the duplicate', async () => {
    const sent: any[] = [];
    const payment: any = {
      id: 'p1',
      leadId: 'lead_1',
      amountRub: 3000,
      status: PaymentStatus.pending,
      offer: { title: 'Аудит и разбор проекта' },
      lead: { id: 'lead_1', telegramChatId: '123', businessConnectionId: 'biz_1' },
    };
    const prisma = {
      payment: {
        findUnique: vi.fn(async () => payment),
        updateMany: vi.fn(async ({ data }: any) => {
          if (payment.status === PaymentStatus.succeeded) return { count: 0 };
          Object.assign(payment, data);
          return { count: 1 };
        }),
      },
      lead: { update: vi.fn(async () => ({})) },
      conversationMessage: { create: vi.fn(async () => ({})) },
      botEvent: { create: vi.fn(async () => ({})) },
    };
    const deps = {
      prisma,
      telegramClient: {
        sendMessage: vi.fn(async (input: any) => {
          sent.push(input);
          return {};
        }),
      },
      notifyPaymentSucceeded: vi.fn(async () => true),
      verifyPayment: vi.fn(async () => ({ status: 'succeeded', paid: true })),
    };
    const notification = {
      event: 'payment.succeeded',
      object: { id: 'p1', status: 'succeeded', paid: true },
    };

    const first = await handleYooKassaWebhook(notification, deps);
    const second = await handleYooKassaWebhook(notification, deps);

    expect(first.handled).toBe(true);
    expect(second).toMatchObject({ handled: true, alreadyProcessed: true });
    expect(sent).toHaveLength(1);
    expect(deps.notifyPaymentSucceeded).toHaveBeenCalledTimes(1);
  });

  it('two RACING succeeded webhooks send exactly one client message', async () => {
    const sent: any[] = [];
    const payment: any = {
      id: 'p1',
      leadId: 'lead_1',
      amountRub: 3000,
      status: PaymentStatus.pending,
      offer: { title: 'Аудит' },
      lead: { id: 'lead_1', telegramChatId: '123', businessConnectionId: 'biz_1' },
    };
    // Both webhooks read `pending` (the race), then hit the atomic claim.
    let claimed = false;
    const prisma = {
      payment: {
        findUnique: vi.fn(async () => ({ ...payment })),
        updateMany: vi.fn(async () => {
          if (claimed) return { count: 0 };
          claimed = true;
          return { count: 1 };
        }),
      },
      lead: { update: vi.fn(async () => ({})) },
      conversationMessage: { create: vi.fn(async () => ({})) },
      botEvent: { create: vi.fn(async () => ({})) },
    };
    const deps = {
      prisma,
      telegramClient: {
        sendMessage: vi.fn(async (input: any) => {
          sent.push(input);
          return {};
        }),
      },
      notifyPaymentSucceeded: vi.fn(async () => true),
      verifyPayment: vi.fn(async () => ({ status: 'succeeded', paid: true })),
    };
    const notification = {
      event: 'payment.succeeded',
      object: { id: 'p1', status: 'succeeded', paid: true },
    };

    const [first, second] = await Promise.all([
      handleYooKassaWebhook(notification, deps),
      handleYooKassaWebhook(notification, deps),
    ]);

    const processed = [first, second].filter((r) => r.handled && !r.alreadyProcessed);
    const duplicates = [first, second].filter((r) => r.alreadyProcessed);
    expect(processed).toHaveLength(1);
    expect(duplicates).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(deps.notifyPaymentSucceeded).toHaveBeenCalledTimes(1);
  });

  it('does not mark paid when re-verification fails', async () => {
    const payment: any = {
      id: 'p2',
      leadId: 'lead_2',
      amountRub: 3000,
      status: PaymentStatus.pending,
      offer: { title: 'Аудит' },
      lead: { id: 'lead_2', telegramChatId: '123', businessConnectionId: 'biz_1' },
    };
    const prisma = {
      payment: { findUnique: vi.fn(async () => payment), update: vi.fn(async () => payment) },
      lead: { update: vi.fn(async () => ({})) },
      conversationMessage: { create: vi.fn(async () => ({})) },
      botEvent: { create: vi.fn(async () => ({})) },
    };
    const result = await handleYooKassaWebhook(
      { event: 'payment.succeeded', object: { id: 'p2', status: 'succeeded', paid: true } },
      {
        prisma,
        telegramClient: { sendMessage: vi.fn(async () => ({})) },
        notifyPaymentSucceeded: vi.fn(async () => true),
        verifyPayment: vi.fn(async () => ({ status: 'pending', paid: false })),
      },
    );

    expect(result.handled).toBe(false);
    expect(prisma.lead.update).not.toHaveBeenCalled();
  });
});
