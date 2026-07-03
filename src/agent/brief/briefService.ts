import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { MessageRole, MessageStatus, type BriefRequest } from '@prisma/client';
import { env, isOpenAIConfigured, llmModel } from '../../config/env';
import { prisma as defaultPrisma } from '../../db/prisma';
import { logger } from '../../utils/logger';
import { telegramClient } from '../../telegram/telegramClient';
import { llmChat } from '../llm';
import { getBriefSettings, type BriefSettings } from '../../settings/settingsService';
import { getTemplateBody } from '../../settings/templates';
import { sanitizeClientMessage } from '../clientMessageStyleGuard';
import { BriefParseError, parseBriefDocument } from './briefDocxParser';
import { extractProjectBrief, extractProjectBriefWithLlm, type ExtractedBriefResult } from './briefExtraction';
import { buildBriefDossierMarkdown } from './briefDossier';
import type { ParsedProjectBrief } from './briefTypes';
import {
  briefStorageDir,
  getActiveBriefTemplate,
  getBriefTemplateById,
  readBriefTemplateBuffer,
} from './briefTemplateService';

/**
 * Brief workflow orchestration (spec §1). Sends the active DOCX to a client,
 * receives the filled file, parses + extracts it, lays the result on the brief
 * request, builds the internal dossier and replies to the client — never falling
 * silent (spec §1.4, §1.9). Every external dependency (prisma / telegram / LLM)
 * is injectable so the flow is unit-testable without a live DB or Telegram.
 */

type LlmChatFn = (system: string, user: string) => Promise<string>;

export interface BriefServiceDeps {
  prisma?: any;
  telegram?: Pick<typeof telegramClient, 'sendMessage' | 'sendDocument'> &
    Partial<Pick<typeof telegramClient, 'sendChatAction'>>;
  llmChat?: LlmChatFn;
  /**
   * When provided (production wiring), the brief analysis reply is SCHEDULED as a
   * delayed, humanized brief_analysis job (spec §19.2) instead of being sent
   * inline — the client gets the quick ack, then the разбор after a realistic
   * pause. Omitted (tests / admin) → inline send, i.e. the original behavior.
   */
  scheduleAnalysis?: (text: string) => Promise<void>;
}

function defaultLlmChat(): LlmChatFn | undefined {
  if (!env.BRIEF_LLM_EXTRACTION_ENABLED || !isOpenAIConfigured()) return undefined;
  return (system, user) =>
    llmChat({
      model: llmModel(),
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    });
}

async function briefSettings(): Promise<BriefSettings | null> {
  return getBriefSettings().catch(() => null);
}

// ---------------------------------------------------------------------------
// Request lookup / creation
// ---------------------------------------------------------------------------
const FINAL_STATUSES = new Set(['reviewed']);

export async function getBriefRequestByConversation(
  conversationId: string,
  deps: BriefServiceDeps = {},
): Promise<BriefRequest | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.briefRequest
    .findFirst({ where: { conversationId }, orderBy: { createdAt: 'desc' } })
    .catch(() => null);
}

async function latestReusable(prisma: any, conversationId: string): Promise<BriefRequest | null> {
  const existing: BriefRequest | null = await prisma.briefRequest
    .findFirst({ where: { conversationId }, orderBy: { createdAt: 'desc' } })
    .catch(() => null);
  if (existing && !FINAL_STATUSES.has(existing.status)) return existing;
  return null;
}

// A brief SEND should only reuse a request that has not yet been uploaded/parsed
// — reusing a parsed/empty/failed row and flipping it back to 'sent' would leave
// stale parsed data on the card. Anything past 'sent' → start a fresh request.
const SEND_REUSABLE_STATUSES = new Set(['not_sent', 'suggested', 'sent']);
async function reusableForSend(prisma: any, conversationId: string): Promise<BriefRequest | null> {
  const existing = await latestReusable(prisma, conversationId);
  return existing && SEND_REUSABLE_STATUSES.has(existing.status) ? existing : null;
}

// ---------------------------------------------------------------------------
// Sending the brief (spec §1.1, §1.3)
// ---------------------------------------------------------------------------
export interface SendBriefInput {
  conversationId: string;
  chatId: string;
  businessConnectionId: string;
  leadId?: string | null;
  templateId?: string | null;
  replyToMessageId?: number;
}

export type SendBriefResult =
  | { ok: true; briefRequestId: string; status: 'sent'; templateId: string }
  | { ok: false; reason: 'no_active_template' | 'template_file_missing' | 'send_failed'; error?: string };

export async function sendBriefToConversation(
  input: SendBriefInput,
  deps: BriefServiceDeps = {},
): Promise<SendBriefResult> {
  const prisma = deps.prisma ?? defaultPrisma;
  const telegram = deps.telegram ?? telegramClient;

  const template = input.templateId
    ? await getBriefTemplateById(input.templateId, { prisma })
    : await getActiveBriefTemplate({ prisma });
  if (!template) return { ok: false, reason: 'no_active_template' };

  const buffer = readBriefTemplateBuffer(template);
  if (!buffer) return { ok: false, reason: 'template_file_missing' };

  const settings = await briefSettings();
  const rawMessage = settings?.sendMessageText || (await getTemplateBody('brief_send'));
  const message = sanitizeClientMessage(rawMessage);

  try {
    if (message) {
      await telegram.sendMessage({
        chatId: input.chatId,
        text: message,
        businessConnectionId: input.businessConnectionId,
        replyToMessageId: input.replyToMessageId,
      });
    }
    await telegram.sendDocument({
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      document: buffer,
      fileName: template.fileName || 'brief.docx',
      mime: template.mimeType,
    });
  } catch (error) {
    return { ok: false, reason: 'send_failed', error: error instanceof Error ? error.message : 'send failed' };
  }

  const reusable = await reusableForSend(prisma, input.conversationId);
  const now = new Date();
  let request: BriefRequest;
  if (reusable) {
    request = await prisma.briefRequest.update({
      where: { id: reusable.id },
      data: { status: 'sent', sentAt: now, templateId: template.id, leadId: input.leadId ?? reusable.leadId },
    });
  } else {
    request = await prisma.briefRequest.create({
      data: {
        conversationId: input.conversationId,
        leadId: input.leadId ?? null,
        templateId: template.id,
        status: 'sent',
        sentAt: now,
      },
    });
  }

  if (input.leadId && message) {
    await prisma.conversationMessage
      .create({
        data: {
          leadId: input.leadId,
          role: MessageRole.assistant,
          text: message,
          chatId: input.chatId,
          businessConnectionId: input.businessConnectionId,
          status: MessageStatus.delivered,
          deliveredAt: now,
          rawJson: { briefRequestId: request.id, kind: 'brief_sent' } as any,
        },
      })
      .catch(() => undefined);
  }

  await prisma.botEvent
    .create({
      data: {
        leadId: input.leadId ?? null,
        type: 'brief_sent',
        payload: { briefRequestId: request.id, templateId: template.id } as any,
      },
    })
    .catch(() => undefined);

  return { ok: true, briefRequestId: request.id, status: 'sent', templateId: template.id };
}

// ---------------------------------------------------------------------------
// Receiving + parsing the filled brief (spec §1.4–§1.8)
// ---------------------------------------------------------------------------
export interface ReceiveBriefInput {
  conversationId: string;
  chatId: string;
  businessConnectionId: string;
  leadId?: string | null;
  buffer: Buffer;
  fileName: string;
  mime?: string | null;
  replyToMessageId?: number;
}

export type ReceiveBriefStatus = 'parsed' | 'empty' | 'parse_failed';

export interface ReceiveBriefResult {
  ok: boolean;
  briefRequestId: string;
  status: ReceiveBriefStatus;
  brief?: ParsedProjectBrief;
  error?: string;
}

async function sendClient(
  deps: BriefServiceDeps,
  input: Pick<ReceiveBriefInput, 'leadId' | 'chatId' | 'businessConnectionId'>,
  text: string,
  meta: Record<string, unknown> = {},
): Promise<void> {
  const telegram = deps.telegram ?? telegramClient;
  const prisma = deps.prisma ?? defaultPrisma;
  const clean = sanitizeClientMessage(text);
  if (!clean) return;
  await telegram
    .sendMessage({ chatId: input.chatId, text: clean, businessConnectionId: input.businessConnectionId })
    .then(async () => {
      if (!input.leadId) return;
      await prisma.conversationMessage
        .create({
          data: {
            leadId: input.leadId,
            role: MessageRole.assistant,
            text: clean,
            chatId: input.chatId,
            businessConnectionId: input.businessConnectionId,
            status: MessageStatus.delivered,
            deliveredAt: new Date(),
            rawJson: meta as any,
          },
        })
        .catch(() => undefined);
    })
    .catch(() => undefined);
}

export async function receiveBriefDocument(
  input: ReceiveBriefInput,
  deps: BriefServiceDeps = {},
): Promise<ReceiveBriefResult> {
  const prisma = deps.prisma ?? defaultPrisma;
  const settings = await briefSettings();

  // Attach to / create a request and mark it uploaded.
  const reusable = await latestReusable(prisma, input.conversationId);
  const now = new Date();
  let filePath: string | null = null;
  const request: BriefRequest = reusable
    ? await prisma.briefRequest.update({
        where: { id: reusable.id },
        data: {
          status: 'uploaded',
          uploadedAt: now,
          leadId: input.leadId ?? reusable.leadId,
          originalFileName: input.fileName,
          originalMimeType: input.mime ?? null,
        },
      })
    : await prisma.briefRequest.create({
        data: {
          conversationId: input.conversationId,
          leadId: input.leadId ?? null,
          status: 'uploaded',
          uploadedAt: now,
          originalFileName: input.fileName,
          originalMimeType: input.mime ?? null,
        },
      });

  try {
    filePath = path.join(briefStorageDir(), `${request.id}-filled${path.extname(input.fileName) || '.docx'}`);
    writeFileSync(filePath, input.buffer);
    await prisma.briefRequest.update({
      where: { id: request.id },
      data: { originalFilePath: filePath, originalFileUrl: `/admin/brief/requests/${request.id}/file` },
    });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'brief file store failed');
  }

  // Acknowledge immediately — never go silent after receiving a file (spec §1.4).
  const ack = settings?.receivedMessageText || (await getTemplateBody('brief_received'));
  await sendClient(deps, input, ack, { briefRequestId: request.id, kind: 'brief_received' });

  // Human "сейчас пробегусь по брифу" pause: keep "печатает…" visible while the
  // brief is parsed + analyzed (the extraction/LLM call is the real pause). Best
  // effort — skipped when the injected telegram client has no sendChatAction.
  const telegram = deps.telegram ?? telegramClient;
  if (typeof telegram.sendChatAction === 'function') {
    await telegram
      .sendChatAction({ chatId: input.chatId, businessConnectionId: input.businessConnectionId, action: 'typing' })
      .catch(() => undefined);
  }

  // Parse the document.
  let text: string;
  let isEmpty: boolean;
  try {
    const parsed = await parseBriefDocument({ buffer: input.buffer, fileName: input.fileName, mime: input.mime });
    text = parsed.text;
    isEmpty = parsed.isEmpty;
  } catch (error) {
    const code = error instanceof BriefParseError ? error.code : 'unknown';
    await prisma.briefRequest.update({ where: { id: request.id }, data: { status: 'parse_failed' } }).catch(() => undefined);
    await sendClient(deps, input, await getTemplateBody('brief_unsupported'), { briefRequestId: request.id, kind: 'brief_parse_failed' });
    await prisma.botEvent
      .create({ data: { leadId: input.leadId ?? null, type: 'brief_parse_failed', payload: { briefRequestId: request.id, code } as any } })
      .catch(() => undefined);
    return { ok: false, briefRequestId: request.id, status: 'parse_failed', error: code };
  }

  // Extract structured data (deterministic + optional LLM enrichment).
  const chat = deps.llmChat ?? defaultLlmChat();
  const extraction: ExtractedBriefResult = isEmpty
    ? extractProjectBrief(text)
    : await extractProjectBriefWithLlm(text, { chat });
  const brief = extraction.brief;
  const dossier = buildBriefDossierMarkdown(brief, {
    humanReviewRequired: settings?.requireHumanReviewAfterParse ?? true,
  });
  const status: ReceiveBriefStatus = extraction.isAlmostEmpty ? 'empty' : 'parsed';

  await prisma.briefRequest
    .update({
      where: { id: request.id },
      data: {
        status,
        parsedAt: new Date(),
        parsedText: text.slice(0, 20000),
        parsedJson: brief as any,
        generatedDocMarkdown: dossier,
        missingFieldsJson: brief.meta.missingCriticalFields as any,
        riskFlagsJson: brief.meta.riskFlags as any,
        confidence: brief.meta.confidence,
        urgencyLevel: brief.meta.urgencyLevel,
      },
    })
    .catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : error }, 'brief request update failed'));

  // Reply to the client in the project's voice (spec §1.8). The extraction picked
  // the right message (enough / not enough / almost empty). In production the
  // разбор is scheduled as a delayed, humanized brief_analysis job (spec §19.2);
  // inline is the fallback for tests / admin (no queue). If scheduling FAILS
  // (Redis down, bad connection id), fall back to an inline send + log so the
  // разбор is never silently dropped (review fix).
  if (deps.scheduleAnalysis) {
    try {
      await deps.scheduleAnalysis(brief.meta.replyToClient);
    } catch (error) {
      logger.warn(
        { err: error instanceof Error ? error.message : error, briefRequestId: request.id },
        'brief analysis schedule failed — sending разбор inline',
      );
      await sendClient(deps, input, brief.meta.replyToClient, { briefRequestId: request.id, kind: 'brief_parsed', status });
    }
  } else {
    await sendClient(deps, input, brief.meta.replyToClient, { briefRequestId: request.id, kind: 'brief_parsed', status });
  }

  // Advance the lead (best-effort) — never blocks the reply.
  if (input.leadId) {
    await prisma.lead
      .update({
        where: { id: input.leadId },
        data: {
          status: status === 'parsed' && brief.meta.missingCriticalFields.length === 0 ? 'brief_ready' : 'brief_in_progress',
          stage: 'needs_analysis',
        },
      })
      .catch(() => undefined);
  }

  await prisma.botEvent
    .create({
      data: {
        leadId: input.leadId ?? null,
        type: status === 'empty' ? 'brief_empty' : 'brief_parsed',
        payload: { briefRequestId: request.id, confidence: brief.meta.confidence, urgency: brief.meta.urgencyLevel } as any,
      },
    })
    .catch(() => undefined);

  return { ok: true, briefRequestId: request.id, status, brief };
}

// ---------------------------------------------------------------------------
// Dossier regeneration + review (spec §3.2)
// ---------------------------------------------------------------------------
export async function regenerateDossier(
  briefRequestId: string,
  deps: BriefServiceDeps = {},
): Promise<BriefRequest | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  const request: BriefRequest | null = await prisma.briefRequest.findUnique({ where: { id: briefRequestId } }).catch(() => null);
  if (!request?.parsedText) return null;
  const chat = deps.llmChat ?? defaultLlmChat();
  const extraction = await extractProjectBriefWithLlm(request.parsedText, { chat });
  const dossier = buildBriefDossierMarkdown(extraction.brief, { humanReviewRequired: true });
  return prisma.briefRequest
    .update({
      where: { id: briefRequestId },
      data: {
        parsedJson: extraction.brief as any,
        generatedDocMarkdown: dossier,
        missingFieldsJson: extraction.brief.meta.missingCriticalFields as any,
        riskFlagsJson: extraction.brief.meta.riskFlags as any,
        confidence: extraction.brief.meta.confidence,
        urgencyLevel: extraction.brief.meta.urgencyLevel,
      },
    })
    .catch(() => null);
}

export async function markBriefReviewed(
  briefRequestId: string,
  deps: BriefServiceDeps = {},
): Promise<BriefRequest | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.briefRequest
    .update({ where: { id: briefRequestId }, data: { status: 'reviewed', reviewedAt: new Date() } })
    .catch(() => null);
}

// ---------------------------------------------------------------------------
// Pure decision helpers (spec §1.2, §8)
// ---------------------------------------------------------------------------
export interface ShouldSendBriefInput {
  settings: BriefSettings;
  collectedFieldsCount: number;
  estimateRequested?: boolean;
  clientReadyToStart?: boolean;
  projectIsComplex?: boolean;
}

/** When (and how) to bring up the brief, per settings (spec §1.2). Pure. */
export function shouldSendBrief(input: ShouldSendBriefInput): { send: boolean; suggest: boolean } {
  const s = input.settings;
  if (!s.enabled || s.autoSendMode === 'off') return { send: false, suggest: false };

  const conditionMet =
    (s.sendWhenEstimateRequested && Boolean(input.estimateRequested)) ||
    (s.sendWhenClientReadyToStart && Boolean(input.clientReadyToStart)) ||
    (s.sendWhenProjectIsComplex && Boolean(input.projectIsComplex)) ||
    input.collectedFieldsCount >= s.sendAfterFieldsCount;

  if (!conditionMet) return { send: false, suggest: false };
  if (s.autoSendMode === 'auto') return { send: true, suggest: false };
  return { send: false, suggest: true }; // 'suggest'
}

/**
 * May the bot move to an automatic estimate after a brief? (spec §8). Blocked
 * when critical fields are missing or a human review is required and not done.
 */
export function canAutoEstimateAfterBrief(input: {
  brief: ParsedProjectBrief;
  requireHumanReview: boolean;
  reviewed: boolean;
}): boolean {
  if (input.brief.meta.missingCriticalFields.length > 0) return false;
  if (input.requireHumanReview && !input.reviewed) return false;
  return true;
}
