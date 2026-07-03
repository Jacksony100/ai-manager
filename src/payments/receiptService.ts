import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { PaymentReceipt, ReceiptStatus } from '@prisma/client';
import { env, isOpenAIConfigured, llmModel } from '../config/env';
import { prisma } from '../db/prisma';
import { llmChat } from '../agent/llm';
import { buildHeaders, getLlmProviderConfig } from '../agent/llm';
import { logger } from '../utils/logger';
import type { PaymentSettings } from '../settings/settingsService';

/**
 * Transfer/SBP receipt analysis (spec §6). Extracts amount / date / recipient /
 * bank / operation status / reference from a receipt using the LLM (from OCR/
 * caption text, or the image itself when RECEIPT_VISION_ENABLED), compares it
 * against the expected amount/recipient, and decides a status. Even with high
 * confidence the final approval is left to the admin unless the operator sets
 * `autoApproveReceiptMinConfidence`.
 */

export interface ReceiptAnalysis {
  amountDetected: number | null;
  recipientDetected: string | null;
  bankDetected: string | null;
  operationDate: string | null; // ISO
  transactionRef: string | null;
  operationStatus: string | null;
  confidence: number; // 0..1
  raw: unknown;
}

export interface ReceiptMatch {
  matchesAmount: boolean | null;
  matchesRecipient: boolean | null;
}

export interface AnalyzeReceiptInput {
  ocrText?: string;
  imageBase64?: string;
  imageMime?: string;
  expectedAmount?: number | null;
  expectedRecipient?: string | null;
}

export interface AnalyzeReceiptDeps {
  chat?: (input: AnalyzeReceiptInput) => Promise<string>;
}

const SYSTEM_PROMPT = [
  'Ты анализируешь платёжный чек/квитанцию о переводе (скрин из банка/СБП или текст).',
  'Верни СТРОГО JSON без пояснений:',
  '{"amount": число_в_рублях_или_null, "currency": "RUB", "date": "ISO8601_или_null", "recipient": "имя_получателя_или_null", "bank": "банк_или_null", "operationStatus": "успешно|в обработке|отклонено|null", "transactionRef": "номер_операции_или_null", "confidence": 0..1}',
  'amount — итоговая сумма перевода числом (без пробелов и валюты). Если чего-то не видно — null.',
  'confidence — насколько ты уверен, что это реальный чек и данные считаны верно.',
].join(' ');

function emptyAnalysis(raw: unknown = null): ReceiptAnalysis {
  return {
    amountDetected: null,
    recipientDetected: null,
    bankDetected: null,
    operationDate: null,
    transactionRef: null,
    operationStatus: null,
    confidence: 0,
    raw,
  };
}

function extractJsonObject(raw: string): string | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  return start >= 0 && end >= start ? candidate.slice(start, end + 1) : null;
}

function toAmount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^\d.,]/g, '').replace(/\s/g, '').replace(',', '.');
    const n = Number(cleaned);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }
  return null;
}

function toStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null;
}

function toDate(value: unknown): string | null {
  const s = toStr(value);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function clamp01(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Parse the LLM JSON response into a typed analysis. Pure, never throws. */
export function parseReceiptAnalysis(raw: string): ReceiptAnalysis {
  const json = extractJsonObject(raw);
  if (!json) return emptyAnalysis(raw);
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    return {
      amountDetected: toAmount(parsed.amount),
      recipientDetected: toStr(parsed.recipient),
      bankDetected: toStr(parsed.bank),
      operationDate: toDate(parsed.date),
      transactionRef: toStr(parsed.transactionRef),
      operationStatus: toStr(parsed.operationStatus),
      confidence: clamp01(parsed.confidence),
      raw: parsed,
    };
  } catch {
    return emptyAnalysis(raw);
  }
}

/** Default LLM caller: vision when enabled + image present, else OCR/caption text. */
async function defaultChat(input: AnalyzeReceiptInput): Promise<string> {
  if (env.RECEIPT_VISION_ENABLED && input.imageBase64) {
    // OpenAI-compatible vision request. Built directly (llmChat is typed for
    // string content) but reuses the shared headers/base URL.
    const cfg = getLlmProviderConfig('chat');
    const headers = await buildHeaders('chat');
    const body = {
      model: llmModel(),
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Проанализируй этот чек и верни JSON.' },
            { type: 'image_url', image_url: { url: `data:${input.imageMime ?? 'image/jpeg'};base64,${input.imageBase64}` } },
          ],
        },
      ],
    };
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`vision receipt analysis failed: ${res.status}`);
    const data = (await res.json()) as any;
    return String(data?.choices?.[0]?.message?.content ?? '');
  }

  const text = (input.ocrText ?? '').trim();
  const context = [
    input.expectedAmount ? `Ожидаемая сумма: ${input.expectedAmount} ₽.` : '',
    input.expectedRecipient ? `Ожидаемый получатель: ${input.expectedRecipient}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return llmChat({
    model: llmModel(),
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `${context}\nТекст/данные чека:\n${text}`.trim() },
    ],
  });
}

export async function analyzeReceipt(
  input: AnalyzeReceiptInput,
  deps: AnalyzeReceiptDeps = {},
): Promise<ReceiptAnalysis> {
  const chat = deps.chat ?? defaultChat;
  const hasText = Boolean(input.ocrText?.trim());
  const hasImage = Boolean(env.RECEIPT_VISION_ENABLED && input.imageBase64);
  if (!hasText && !hasImage) return emptyAnalysis();
  if (!deps.chat && !isOpenAIConfigured()) return emptyAnalysis();
  try {
    return parseReceiptAnalysis(await chat(input));
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'analyzeReceipt failed');
    return emptyAnalysis();
  }
}

/** Compare detected amount/recipient to what we expected. Pure. */
export function evaluateReceipt(
  analysis: ReceiptAnalysis,
  opts: { expectedAmount?: number | null; expectedRecipient?: string | null },
): ReceiptMatch {
  let matchesAmount: boolean | null = null;
  if (opts.expectedAmount != null && analysis.amountDetected != null) {
    // Allow a 1% tolerance for rounding/fees.
    const tolerance = Math.max(1, Math.round(opts.expectedAmount * 0.01));
    matchesAmount = Math.abs(analysis.amountDetected - opts.expectedAmount) <= tolerance;
  }

  let matchesRecipient: boolean | null = null;
  if (opts.expectedRecipient && analysis.recipientDetected) {
    const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const exp = norm(opts.expectedRecipient);
    const got = norm(analysis.recipientDetected);
    const expTokens = exp.split(' ').filter((t) => t.length > 1);
    matchesRecipient = expTokens.length > 0 && expTokens.some((t) => got.includes(t));
  }

  return { matchesAmount, matchesRecipient };
}

/** Decide the receipt status from analysis + matches + admin settings. Pure. */
export function decideReceiptStatus(
  analysis: ReceiptAnalysis,
  match: ReceiptMatch,
  settings: Pick<PaymentSettings, 'autoApproveReceiptMinConfidence'>,
): ReceiptStatus {
  const threshold = settings.autoApproveReceiptMinConfidence;
  if (threshold == null) return 'needs_review';
  if (analysis.confidence < threshold) return 'needs_review';
  // Never auto-approve on an explicit mismatch...
  if (match.matchesAmount === false || match.matchesRecipient === false) return 'needs_review';
  // ...nor when neither the amount NOR the recipient could actually be verified
  // (both null = unreadable receipt): a high LLM confidence alone must not pass
  // an unverifiable payment. At least one field must positively match.
  if (match.matchesAmount !== true && match.matchesRecipient !== true) return 'needs_review';
  return 'approved';
}

/** Absolute receipt storage dir, created on demand. Shared by all upload paths. */
export function receiptStorageDir(): string {
  const dir = path.isAbsolute(env.RECEIPT_STORAGE_DIR)
    ? env.RECEIPT_STORAGE_DIR
    : path.join(process.cwd(), env.RECEIPT_STORAGE_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export interface CreateReceiptInput {
  leadId?: string | null;
  paymentId?: string | null;
  estimateId?: string | null;
  conversationId?: string | null;
  fileUrl: string;
  filePath?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  expectedAmount?: number | null;
}

export async function createReceipt(input: CreateReceiptInput): Promise<PaymentReceipt> {
  return prisma.paymentReceipt.create({
    data: {
      leadId: input.leadId ?? null,
      paymentId: input.paymentId ?? null,
      estimateId: input.estimateId ?? null,
      conversationId: input.conversationId ?? null,
      fileUrl: input.fileUrl,
      filePath: input.filePath ?? null,
      mimeType: input.mimeType ?? null,
      fileSize: input.fileSize ?? null,
      expectedAmount: input.expectedAmount ?? null,
      status: 'uploaded',
    },
  });
}

/**
 * Analyze a stored receipt and persist the result. `analysisInput` supplies the
 * OCR text / image bytes and expected values. Best-effort: on failure the row is
 * left in needs_review for the admin.
 */
export async function analyzeAndUpdateReceipt(
  receiptId: string,
  analysisInput: AnalyzeReceiptInput,
  settings: Pick<PaymentSettings, 'autoApproveReceiptMinConfidence'>,
  deps: AnalyzeReceiptDeps = {},
): Promise<PaymentReceipt | null> {
  await prisma.paymentReceipt.update({ where: { id: receiptId }, data: { status: 'analyzing' } }).catch(() => null);
  const analysis = await analyzeReceipt(analysisInput, deps);
  const match = evaluateReceipt(analysis, {
    expectedAmount: analysisInput.expectedAmount,
    expectedRecipient: analysisInput.expectedRecipient,
  });
  const status = decideReceiptStatus(analysis, match, settings);
  return prisma.paymentReceipt
    .update({
      where: { id: receiptId },
      data: {
        status,
        amountDetected: analysis.amountDetected,
        recipientDetected: analysis.recipientDetected,
        bankDetected: analysis.bankDetected,
        operationDate: analysis.operationDate ? new Date(analysis.operationDate) : null,
        transactionRef: analysis.transactionRef,
        operationStatus: analysis.operationStatus,
        confidence: analysis.confidence,
        matchesAmount: match.matchesAmount,
        matchesRecipient: match.matchesRecipient,
        analysisJson: analysis.raw as any,
      },
    })
    .catch((error) => {
      logger.warn({ err: error instanceof Error ? error.message : error, receiptId }, 'receipt update failed');
      return null;
    });
}
