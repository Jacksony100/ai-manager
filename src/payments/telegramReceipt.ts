import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { MessageRole, MessageStatus, PaymentStatus } from '@prisma/client';
import { prisma as defaultPrisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { telegramClient } from '../telegram/telegramClient';
import { notifyAdmin } from '../admin/adminNotifier';
import { getPaymentSettings } from '../settings/settingsService';
import { getTemplateBody } from '../settings/templates';
import {
  analyzeAndUpdateReceipt,
  createReceipt,
  receiptStorageDir,
} from './receiptService';

/**
 * Ingest a receipt a client sent in the Telegram chat (spec §6): download the
 * file, store it, create + analyze a PaymentReceipt, acknowledge to the client,
 * and route the result (auto-approved vs needs manual review) to the admin.
 * Guarded by the caller so it only fires when a transfer/receipt is expected.
 */
export interface IngestReceiptInput {
  leadId: string;
  chatId: string;
  businessConnectionId: string;
  fileId: string;
  mime: string;
}

export interface IngestReceiptDeps {
  prisma?: any;
  telegram?: Pick<typeof telegramClient, 'getFile' | 'downloadFile' | 'sendMessage'>;
}

function extForMime(mime: string): string {
  if (/pdf/i.test(mime)) return '.pdf';
  if (/png/i.test(mime)) return '.png';
  if (/webp/i.test(mime)) return '.webp';
  return '.jpg';
}

async function expectedAmountForLead(prisma: any, leadId: string): Promise<number | null> {
  const payment = await prisma.payment.findFirst({
    where: { leadId, status: { in: [PaymentStatus.pending, PaymentStatus.waiting_for_capture] } },
    orderBy: { createdAt: 'desc' },
    select: { amountRub: true },
  });
  if (payment?.amountRub) return payment.amountRub;
  const estimate = await prisma.estimate.findFirst({
    where: { leadId, status: { notIn: ['cancelled', 'rejected'] } },
    orderBy: { createdAt: 'desc' },
    select: { totalFrom: true },
  });
  return estimate?.totalFrom || null;
}

export async function ingestTelegramReceipt(
  input: IngestReceiptInput,
  deps: IngestReceiptDeps = {},
): Promise<{ receiptId: string; status: string } | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  const telegram = deps.telegram ?? telegramClient;

  let buffer: Buffer;
  try {
    const file = await telegram.getFile(input.fileId);
    if (!file.file_path) return null;
    buffer = await telegram.downloadFile(file.file_path);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'receipt download failed');
    return null;
  }

  const settings = await getPaymentSettings();
  const expectedAmount = await expectedAmountForLead(prisma, input.leadId);

  const receipt = await createReceipt({
    leadId: input.leadId,
    conversationId: input.chatId,
    fileUrl: '',
    mimeType: input.mime,
    fileSize: buffer.length,
    expectedAmount,
  });
  const filePath = path.join(receiptStorageDir(), `${receipt.id}${extForMime(input.mime)}`);
  writeFileSync(filePath, buffer);
  await prisma.paymentReceipt.update({
    where: { id: receipt.id },
    data: { filePath, fileUrl: `/admin/receipts/${receipt.id}/file` },
  });

  const send = async (text: string) => {
    if (!text) return;
    await telegram
      .sendMessage({ chatId: input.chatId, text, businessConnectionId: input.businessConnectionId })
      .then(async () => {
        await prisma.conversationMessage.create({
          data: {
            leadId: input.leadId,
            role: MessageRole.assistant,
            text,
            chatId: input.chatId,
            businessConnectionId: input.businessConnectionId,
            status: MessageStatus.delivered,
            deliveredAt: new Date(),
            rawJson: { receiptId: receipt.id },
          },
        });
      })
      .catch(() => undefined);
  };

  // Acknowledge receipt to the client.
  await send(await getTemplateBody('receipt_received'));
  await prisma.lead.update({ where: { id: input.leadId }, data: { stage: 'receipt_review' } }).catch(() => undefined);

  if (!settings.autoAnalyzeReceipts) {
    await notifyAdmin(`Пришёл чек по лиду ${input.leadId} — нужна ручная проверка.`).catch(() => undefined);
    return { receiptId: receipt.id, status: 'uploaded' };
  }

  const expectedRecipient = settings.sbpRecipientName || settings.bankRecipientName || null;
  const analyzed = await analyzeAndUpdateReceipt(
    receipt.id,
    {
      expectedAmount,
      expectedRecipient,
      // Image bytes for the vision path (used only when RECEIPT_VISION_ENABLED).
      ...(input.mime.startsWith('image/') ? { imageBase64: buffer.toString('base64'), imageMime: input.mime } : {}),
    },
    settings,
  );
  const status = analyzed?.status ?? 'needs_review';

  if (status === 'approved') {
    await send(await getTemplateBody('receipt_approved'));
    await notifyAdmin(`Чек по лиду ${input.leadId} автоматически сверён и принят.`).catch(() => undefined);
  } else {
    await send(await getTemplateBody('receipt_needs_review'));
    await notifyAdmin(
      `Чек по лиду ${input.leadId} требует проверки (${analyzed?.matchesAmount === false ? 'сумма не сходится' : 'низкая уверенность'}).`,
    ).catch(() => undefined);
  }

  return { receiptId: receipt.id, status };
}
