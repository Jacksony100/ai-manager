import { randomUUID } from 'node:crypto';
import { env } from '../config/env';

const YOOKASSA_API_BASE = 'https://api.yookassa.ru/v3';

export interface YooKassaAmount {
  value: string;
  currency: string;
}

export interface YooKassaPaymentRequest {
  amount: YooKassaAmount;
  capture: boolean;
  confirmation: {
    type: 'redirect';
    return_url: string;
  };
  description: string;
  metadata: Record<string, string>;
}

export interface YooKassaPayment {
  id: string;
  status: 'pending' | 'waiting_for_capture' | 'succeeded' | 'canceled' | string;
  paid: boolean;
  amount: YooKassaAmount;
  confirmation?: {
    type?: string;
    confirmation_url?: string;
  };
  metadata?: Record<string, string>;
}

function authHeader(): string {
  return `Basic ${Buffer.from(`${env.YOOKASSA_SHOP_ID}:${env.YOOKASSA_SECRET_KEY}`).toString('base64')}`;
}

async function yookassaFetch<T>(
  path: string,
  init: RequestInit & { idempotenceKey?: string } = {},
): Promise<T> {
  const response = await fetch(`${YOOKASSA_API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: authHeader(),
      ...(init.idempotenceKey ? { 'Idempotence-Key': init.idempotenceKey } : {}),
      ...init.headers,
    },
  });

  const data = (await response.json().catch(() => ({}))) as T;
  if (!response.ok) {
    throw new Error(`YooKassa request failed: ${response.status} ${JSON.stringify(data)}`);
  }
  return data;
}

export async function createYooKassaPayment(
  body: YooKassaPaymentRequest,
  idempotenceKey: string = randomUUID(),
): Promise<YooKassaPayment> {
  return yookassaFetch<YooKassaPayment>('/payments', {
    method: 'POST',
    body: JSON.stringify(body),
    idempotenceKey,
  });
}

export async function getYooKassaPayment(paymentId: string): Promise<YooKassaPayment> {
  return yookassaFetch<YooKassaPayment>(`/payments/${paymentId}`, { method: 'GET' });
}
