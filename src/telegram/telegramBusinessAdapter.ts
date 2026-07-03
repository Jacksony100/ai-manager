import { LeadStatus, MessageRole } from '@prisma/client';
import { prisma as defaultPrisma, isPrismaUniqueViolation } from '../db/prisma';
import { handleInboundBusinessMessage } from '../agent/inboundHandler';
import { ingestTelegramReceipt } from '../payments/telegramReceipt';
import { ingestTelegramBriefDocument } from '../agent/brief/telegramBrief';
import { isDocxFileName, isDocxMime, looksLikeBrief } from '../agent/brief/briefDocxParser';
import {
  messageDocumentAttachment,
  messageReceiptAttachment,
  messageText,
  type TelegramBusinessConnection,
  type TelegramMessage,
  type TelegramUpdate,
} from './telegram.types';

export interface BusinessInboundMessage {
  leadId: string;
  conversationMessageId: string;
  isNewLead: boolean;
  chatId: string;
  chatType: string;
  businessConnectionId: string;
  telegramUserId: string | null;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  text: string;
  telegramMessageId: number;
}

export interface BusinessAdapterDeps {
  prisma?: any;
  inboundHandler?: (message: BusinessInboundMessage) => Promise<unknown>;
  ingestReceipt?: typeof ingestTelegramReceipt;
  ingestBrief?: typeof ingestTelegramBriefDocument;
}

export type BusinessMessageAdapterResult =
  | { processed: true; leadId: string; conversationMessageId: string }
  | { processed: false; reason: string };

function stringId(value: number | string | undefined | null): string | null {
  return value === undefined || value === null ? null : String(value);
}

function normalizeBusinessMessage(message: TelegramMessage): Omit<
  BusinessInboundMessage,
  'leadId' | 'conversationMessageId' | 'isNewLead'
> | null {
  const text = messageText(message);
  const businessConnectionId = message.business_connection_id;

  if (!businessConnectionId) return null;
  if (message.chat.type !== 'private') return null;
  if (!text) return null;

  return {
    chatId: String(message.chat.id),
    chatType: message.chat.type,
    businessConnectionId,
    telegramUserId: stringId(message.from?.id),
    username: message.from?.username ?? null,
    firstName: message.from?.first_name ?? null,
    lastName: message.from?.last_name ?? null,
    text,
    telegramMessageId: message.message_id,
  };
}

/**
 * When a lead who is settling by transfer/SBP sends a receipt image/PDF (no
 * text), download+analyze it as a PaymentReceipt instead of dropping the update
 * (spec §6). Returns null when it is not a receipt we should ingest, so the
 * caller falls back to the normal empty-text handling.
 */
async function tryIngestReceiptAttachment(
  message: TelegramMessage,
  prisma: any,
  deps: BusinessAdapterDeps,
): Promise<BusinessMessageAdapterResult | null> {
  const attachment = messageReceiptAttachment(message);
  const bcid = message.business_connection_id;
  const chatId = String(message.chat.id);
  if (!attachment || !bcid) return null;

  const lead = await prisma.lead.findFirst({
    where: { telegramChatId: chatId, businessConnectionId: bcid },
  });
  const awaiting =
    lead &&
    (lead.paymentMethod === 'bank_transfer' ||
      lead.paymentMethod === 'sbp_transfer' ||
      lead.stage === 'payment_pending' ||
      lead.stage === 'payment_method_selection' ||
      lead.stage === 'receipt_review');
  if (!lead || !awaiting) return null;

  // Dedup redelivered attachment updates via the unique inbound key, then ingest.
  try {
    await prisma.conversationMessage.create({
      data: {
        leadId: lead.id,
        role: MessageRole.user,
        text: '[Чек об оплате]',
        telegramMessageId: message.message_id,
        chatId,
        businessConnectionId: bcid,
        inboundDedupKey: `${bcid}:${chatId}:${message.message_id}`,
        rawJson: message as any,
      },
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) return { processed: false, reason: 'duplicate_update' };
    throw error;
  }

  const ingest = deps.ingestReceipt ?? ingestTelegramReceipt;
  await ingest({ leadId: lead.id, chatId, businessConnectionId: bcid, fileId: attachment.fileId, mime: attachment.mime }).catch(
    () => undefined,
  );
  return { processed: true, leadId: lead.id, conversationMessageId: '' };
}

/**
 * A filled brief document (spec §1.4). DOCX is always treated as a brief; other
 * formats (pdf/txt) are treated as a brief only when the file name looks like a
 * brief AND a brief is currently awaited on this conversation, so real receipts
 * still flow to the receipt path. Returns null to fall through when it's not one.
 */
async function tryIngestBriefDocument(
  message: TelegramMessage,
  prisma: any,
  deps: BusinessAdapterDeps,
): Promise<BusinessMessageAdapterResult | null> {
  const doc = messageDocumentAttachment(message);
  const bcid = message.business_connection_id;
  const chatId = String(message.chat.id);
  if (!doc || !bcid) return null;

  const lead = await prisma.lead.findFirst({
    where: { telegramChatId: chatId, businessConnectionId: bcid },
  });
  if (!lead) return null;

  let treatAsBrief = isDocxMime(doc.mime) || isDocxFileName(doc.fileName);
  if (!treatAsBrief && looksLikeBrief(doc.fileName)) {
    const awaiting = await prisma.briefRequest
      ?.findFirst?.({
        where: { conversationId: chatId, status: { in: ['sent', 'suggested', 'uploaded'] } },
      })
      .catch(() => null);
    treatAsBrief = Boolean(awaiting);
  }
  if (!treatAsBrief) return null;

  // Dedup redelivered attachment updates via the unique inbound key, then ingest.
  try {
    await prisma.conversationMessage.create({
      data: {
        leadId: lead.id,
        role: MessageRole.user,
        text: `[Заполненный бриф: ${doc.fileName}]`,
        telegramMessageId: message.message_id,
        chatId,
        businessConnectionId: bcid,
        inboundDedupKey: `${bcid}:${chatId}:${message.message_id}`,
        rawJson: message as any,
      },
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) return { processed: false, reason: 'duplicate_update' };
    throw error;
  }

  const ingest = deps.ingestBrief ?? ingestTelegramBriefDocument;
  await ingest({
    leadId: lead.id,
    conversationId: chatId,
    chatId,
    businessConnectionId: bcid,
    fileId: doc.fileId,
    fileName: doc.fileName,
    mime: doc.mime,
  }).catch(() => undefined);
  return { processed: true, leadId: lead.id, conversationMessageId: '' };
}

export async function processBusinessMessageUpdate(
  update: TelegramUpdate,
  deps: BusinessAdapterDeps = {},
): Promise<BusinessMessageAdapterResult> {
  const prisma = deps.prisma ?? defaultPrisma;
  const inboundHandler = deps.inboundHandler ?? handleInboundBusinessMessage;
  if (!update.business_message) {
    return { processed: false, reason: 'not_business_message' };
  }
  if (!update.business_message.business_connection_id) {
    return { processed: false, reason: 'missing_business_connection_id' };
  }
  if (update.business_message.chat.type !== 'private') {
    return { processed: false, reason: 'not_private_chat' };
  }
  // A filled brief DOCX may arrive WITH a caption (spec §1.4). Handle the
  // document attachment FIRST — otherwise the caption routes it to the plain-text
  // path and the file is never ingested. tryIngestBriefDocument returns null for
  // non-brief documents, so a captioned non-brief file still falls through.
  if (update.business_message.document) {
    const briefResult = await tryIngestBriefDocument(update.business_message, prisma, deps);
    if (briefResult) return briefResult;
  }
  if (!messageText(update.business_message)) {
    // No text — a filled brief DOCX (spec §1.4) or a transfer receipt (spec §6)
    // is ingested instead of being dropped. Brief first (DOCX is unambiguous),
    // then receipt (image/PDF).
    const briefResult = await tryIngestBriefDocument(update.business_message, prisma, deps);
    if (briefResult) return briefResult;
    const receiptResult = await tryIngestReceiptAttachment(update.business_message, prisma, deps);
    if (receiptResult) return receiptResult;
    return { processed: false, reason: 'empty_text' };
  }

  const normalized = normalizeBusinessMessage(update.business_message);
  if (!normalized) {
    return { processed: false, reason: 'invalid_business_message' };
  }

  // Dedup redelivered Telegram updates: same inbound message must not be
  // processed twice (which would schedule a second outbound reply). This
  // findFirst is only a cheap fast path — the real guarantee is the unique
  // inboundDedupKey below, which holds even for two parallel deliveries.
  const duplicate = await prisma.conversationMessage.findFirst({
    where: {
      businessConnectionId: normalized.businessConnectionId,
      chatId: normalized.chatId,
      telegramMessageId: normalized.telegramMessageId,
      role: MessageRole.user,
    },
  });
  if (duplicate) {
    return { processed: false, reason: 'duplicate_update' };
  }

  const findLead = () =>
    prisma.lead.findFirst({
      where: {
        telegramChatId: normalized.chatId,
        businessConnectionId: normalized.businessConnectionId,
      },
    });

  const existingLead = await findLead();

  let lead;
  if (existingLead) {
    lead = await prisma.lead.update({
      where: { id: existingLead.id },
      data: {
        telegramUserId: normalized.telegramUserId ?? existingLead.telegramUserId,
        username: normalized.username ?? existingLead.username,
        firstName: normalized.firstName ?? existingLead.firstName,
        lastName: normalized.lastName ?? existingLead.lastName,
        lastUserMessageAt: new Date(),
      },
    });
  } else {
    try {
      lead = await prisma.lead.create({
        data: {
          telegramChatId: normalized.chatId,
          telegramUserId: normalized.telegramUserId,
          businessConnectionId: normalized.businessConnectionId,
          username: normalized.username,
          firstName: normalized.firstName,
          lastName: normalized.lastName,
          status: LeadStatus.new,
          lastUserMessageAt: new Date(),
        },
      });
    } catch (error) {
      // Parallel delivery created the lead first (unique on chat+connection) —
      // reuse it instead of failing the whole update.
      if (!isPrismaUniqueViolation(error)) throw error;
      lead = await findLead();
      if (!lead) throw error;
    }
  }

  const inboundDedupKey = `${normalized.businessConnectionId}:${normalized.chatId}:${normalized.telegramMessageId}`;

  let conversationMessage;
  try {
    conversationMessage = await prisma.conversationMessage.create({
      data: {
        leadId: lead.id,
        role: MessageRole.user,
        text: normalized.text,
        telegramMessageId: normalized.telegramMessageId,
        chatId: normalized.chatId,
        businessConnectionId: normalized.businessConnectionId,
        inboundDedupKey,
        rawJson: update.business_message as any,
      },
    });
  } catch (error) {
    // DB-level dedupe: the same update raced past the findFirst check above.
    // The other insert won; do not schedule a second outbound job.
    if (isPrismaUniqueViolation(error)) {
      return { processed: false, reason: 'duplicate_update' };
    }
    throw error;
  }

  await inboundHandler({
    ...normalized,
    leadId: lead.id,
    conversationMessageId: conversationMessage.id,
    isNewLead: !existingLead,
  });

  return {
    processed: true,
    leadId: lead.id,
    conversationMessageId: conversationMessage.id,
  };
}

export async function handleBusinessConnectionUpdate(
  connection: TelegramBusinessConnection,
  deps: BusinessAdapterDeps = {},
): Promise<void> {
  const prisma = deps.prisma ?? defaultPrisma;
  const canReply = connection.can_reply ?? connection.rights?.can_reply ?? false;
  const isEnabled = connection.is_enabled ?? true;

  await prisma.accountConnection.upsert({
    where: { businessConnectionId: connection.id },
    create: {
      businessConnectionId: connection.id,
      telegramUserId: stringId(connection.user?.id),
      userChatId: stringId(connection.user_chat_id),
      username: connection.user?.username ?? null,
      canReply,
      isEnabled,
      autopilotEnabled: isEnabled,
      rights: connection.rights ?? null,
      rawJson: connection as any,
    },
    update: {
      telegramUserId: stringId(connection.user?.id),
      userChatId: stringId(connection.user_chat_id),
      username: connection.user?.username ?? null,
      canReply,
      isEnabled,
      ...(isEnabled ? {} : { autopilotEnabled: false }),
      rights: connection.rights ?? null,
      rawJson: connection as any,
    },
  });

  await prisma.botEvent.create({
    data: {
      type: isEnabled ? 'business_connection_enabled' : 'business_connection_disabled',
      payload: {
        businessConnectionId: connection.id,
        canReply,
        userId: connection.user?.id,
      },
    },
  });
}
