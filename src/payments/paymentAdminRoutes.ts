import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ReceiptStatus } from '@prisma/client';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { requireAdminToken } from '../admin/adminAuth';
import { resolvePayableProduct } from '../catalog/catalogService';
import { createPaymentForLead } from './paymentService';
import { getPaymentSettings } from '../settings/settingsService';
import {
  analyzeAndUpdateReceipt,
  createReceipt,
  receiptStorageDir,
  type AnalyzeReceiptInput,
} from './receiptService';

/**
 * Payments + transfer/SBP receipts admin API (spec §5, §6, §12). Operator-driven
 * (the client pays via Telegram/YooKassa link). Receipt files are stored on disk
 * and served via an admin-authenticated download route.
 */

function receiptImageBase64(receipt: { filePath: string | null; mimeType: string | null }): { imageBase64?: string; imageMime?: string } {
  if (!env.RECEIPT_VISION_ENABLED || !receipt.filePath || !existsSync(receipt.filePath)) return {};
  try {
    return { imageBase64: readFileSync(receipt.filePath).toString('base64'), imageMime: receipt.mimeType ?? 'image/jpeg' };
  } catch {
    return {};
  }
}

async function runReceiptAnalysis(receiptId: string, extra: { ocrText?: string } = {}): Promise<unknown> {
  const receipt = await prisma.paymentReceipt.findUnique({ where: { id: receiptId } });
  if (!receipt) return null;
  const settings = await getPaymentSettings();
  const expectedRecipient = settings.sbpRecipientName || settings.bankRecipientName || null;
  const input: AnalyzeReceiptInput = {
    ocrText: extra.ocrText,
    expectedAmount: receipt.expectedAmount,
    expectedRecipient,
    ...receiptImageBase64(receipt),
  };
  return analyzeAndUpdateReceipt(receiptId, input, settings);
}

export async function paymentAdminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  // --- YooKassa link creation (spec §5) ---
  app.post('/payments/yookassa/create-link', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = z
      .object({ leadId: z.string(), productCode: z.string().optional(), serviceId: z.string().optional() })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });

    const settings = await getPaymentSettings();
    if (!settings.yookassaEnabled) {
      return reply.code(400).send({ ok: false, error: 'YooKassa выключена в настройках оплат' });
    }
    const code = parsed.data.productCode ?? parsed.data.serviceId;
    if (!code) return reply.code(400).send({ ok: false, error: 'productCode или serviceId обязателен' });
    const payable = await resolvePayableProduct(code);
    if (!payable) return reply.code(404).send({ ok: false, error: 'Услуга не найдена или не оплачивается онлайн' });

    try {
      const payment = await createPaymentForLead(parsed.data.leadId, payable.code, { product: payable });
      return { ok: true, payment };
    } catch (error) {
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : 'payment failed' });
    }
  });

  app.get('/admin/payments', async (req: FastifyRequest) => {
    const q = req.query as { leadId?: string; status?: string; take?: string };
    const take = Math.min(Number(q.take) || 50, 200);
    const payments = await prisma.payment.findMany({
      where: {
        ...(q.leadId ? { leadId: q.leadId } : {}),
        ...(q.status ? { status: q.status as any } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take,
      include: { offer: true },
    });
    return { ok: true, payments };
  });

  // --- Transfer/SBP receipt upload (spec §6) ---
  app.post('/payments/transfer/receipt-upload', async (req: FastifyRequest, reply: FastifyReply) => {
    // Per-call fileSize limit so receipts are capped at RECEIPT_UPLOAD_MAX_MB (the
    // global multipart limit is the much larger memory-export limit). Exceeding it
    // sets `uploaded.file.truncated`, handled below.
    const uploaded = await (req as any)
      .file?.({ limits: { fileSize: env.RECEIPT_UPLOAD_MAX_MB * 1024 * 1024 } })
      .catch(() => null);
    // Fields (leadId/expectedAmount) may accompany the multipart file.
    const fields = (uploaded?.fields ?? {}) as Record<string, { value?: string } | undefined>;
    const leadId = fields.leadId?.value ?? (req.query as any)?.leadId ?? null;
    const expectedAmount = Number(fields.expectedAmount?.value ?? (req.query as any)?.expectedAmount) || null;

    if (!uploaded) {
      // Allow registering a receipt by URL (e.g. already-stored file) as a fallback.
      // fileUrl must be a relative path or an http(s) URL — never a javascript:/
      // data: URI (which would become a stored XSS once rendered as an <a href>).
      const parsed = z
        .object({
          leadId: z.string().optional(),
          fileUrl: z.string().regex(/^(https?:\/\/|\/)[^\s]*$/i, 'fileUrl must be a path or http(s) URL'),
          expectedAmount: z.coerce.number().optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ ok: false, error: 'Файл не передан (multipart) и нет fileUrl' });
      const receipt = await createReceipt({ leadId: parsed.data.leadId ?? null, fileUrl: parsed.data.fileUrl, expectedAmount: parsed.data.expectedAmount ?? null });
      return { ok: true, receipt };
    }

    // Only a clean alphanumeric extension survives; the on-disk name is the
    // server-generated cuid, so a hostile filename can't traverse the storage dir.
    const ext = (path.extname(uploaded.filename || '').match(/^\.[a-z0-9]{1,8}$/i) ?? ['.bin'])[0];
    const receiptRow = await createReceipt({ leadId, fileUrl: '', expectedAmount });
    const filePath = path.join(receiptStorageDir(), `${receiptRow.id}${ext}`);
    try {
      await pipeline(uploaded.file, createWriteStream(filePath));
      if (uploaded.file?.truncated) {
        return reply.code(413).send({ ok: false, error: `Файл больше лимита ${env.RECEIPT_UPLOAD_MAX_MB} МБ` });
      }
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : error }, 'receipt upload failed');
      return reply.code(400).send({ ok: false, error: 'Не удалось сохранить файл' });
    }
    const receipt = await prisma.paymentReceipt.update({
      where: { id: receiptRow.id },
      data: { filePath, mimeType: uploaded.mimetype ?? null, fileUrl: `/admin/receipts/${receiptRow.id}/file` },
    });
    return { ok: true, receipt };
  });

  app.post('/payments/transfer/receipt-analyze', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = z.object({ receiptId: z.string(), ocrText: z.string().max(20000).optional() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const receipt = await runReceiptAnalysis(parsed.data.receiptId, { ocrText: parsed.data.ocrText });
    if (!receipt) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, receipt };
  });

  app.get('/admin/receipts', async (req: FastifyRequest) => {
    const q = req.query as { status?: ReceiptStatus; leadId?: string; take?: string };
    const take = Math.min(Number(q.take) || 50, 200);
    const receipts = await prisma.paymentReceipt.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.leadId ? { leadId: q.leadId } : {}) },
      orderBy: { createdAt: 'desc' },
      take,
    });
    return { ok: true, receipts };
  });

  app.get('/admin/receipts/:id/file', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const receipt = await prisma.paymentReceipt.findUnique({ where: { id } });
    if (!receipt?.filePath || !existsSync(receipt.filePath)) {
      return reply.code(404).send({ ok: false, error: 'not found' });
    }
    reply.header('Content-Type', receipt.mimeType ?? 'application/octet-stream');
    return reply.send(readFileSync(receipt.filePath));
  });

  const setReceiptStatus = async (id: string, status: ReceiptStatus, adminComment?: string) =>
    prisma.paymentReceipt.update({ where: { id }, data: { status, ...(adminComment ? { adminComment } : {}) } }).catch(() => null);

  const approve = async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { adminComment?: string };
    const receipt = await setReceiptStatus(id, ReceiptStatus.approved, body.adminComment);
    if (!receipt) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, receipt };
  };
  const reject = async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { adminComment?: string };
    const receipt = await setReceiptStatus(id, ReceiptStatus.rejected, body.adminComment);
    if (!receipt) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, receipt };
  };

  // Primary receipt approve/reject.
  app.post('/admin/receipts/:id/approve', approve);
  app.post('/admin/receipts/:id/reject', reject);
  // Spec-path aliases (§12): /admin/payments/:id/approve|reject act on a receipt id.
  app.post('/admin/payments/:id/approve', approve);
  app.post('/admin/payments/:id/reject', reject);
}
