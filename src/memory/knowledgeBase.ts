import { llmModel } from '../config/env';
import { prisma } from '../db/prisma';
import { llmChat } from '../agent/llm';
import { logger } from '../utils/logger';
import { sha256 } from './memoryService';

/**
 * "Knowledge base" = a compact, always-injected memory distilled by the LLM from
 * an uploaded Telegram export (the owner's own messages). No embeddings needed:
 * the whole KB is small enough to sit in every prompt, so the bot answers from
 * the owner's real services/prices/process/FAQ/tone instead of inventing them.
 *
 * Stored as a single MemoryChunk (chunkIndex 0) under one MemoryDocument in the
 * `kb` namespace; getActiveKnowledgeBase() reads the latest, cached briefly.
 */

const KB_NAMESPACE = 'kb';
const KB_SOURCE = 'telegram_export';
const KB_PATH = 'active';
const KB_MAX_CHARS = 6000;
const KB_INPUT_MAX_CHARS = 40_000;
const KB_CACHE_TTL_MS = 60_000;

const DISTILL_SYSTEM = [
  'Ты аналитик. По сообщениям менеджера (владельца бизнеса) из его переписок с клиентами собери компактную БАЗУ ЗНАНИЙ для его продающего ассистента, который пишет от лица менеджера.',
  'Бери только факты и формулировки из текста, ничего не выдумывай. Если чего-то нет в сообщениях - не добавляй.',
  'Разделы (только те, по которым есть данные): УСЛУГИ; ЦЕНЫ И ПАКЕТЫ; ПРОЦЕСС И СРОКИ; ЧАСТЫЕ ВОПРОСЫ И ОТВЕТЫ; ВОЗРАЖЕНИЯ И КАК ИХ ОТРАБАТЫВАТЬ; ТОН И ТИПОВЫЕ ФРАЗЫ МЕНЕДЖЕРА; ЧЕГО НЕ ОБЕЩАТЬ.',
  'Простой текст, без markdown, без символов * и #, без длинного тире. Коротко, по делу, до 6000 символов.',
  'НЕ включай телефоны, e-mail, ссылки, платёжные ссылки, адреса и другие персональные данные.',
].join(' ');

export interface DistillResult {
  content: string;
  ownerMessageCount: number;
}

/** LLM-distill the owner's messages into the KB text. Bounded input and output. */
export async function distillKnowledgeBase(ownerMessages: string[]): Promise<DistillResult> {
  const cleaned = ownerMessages.map((m) => m.trim()).filter(Boolean);
  const joinedFull = cleaned.join('\n');
  // Keep the NEWEST ~40k chars (tail) — recent messages carry current prices/services.
  const joined =
    joinedFull.length > KB_INPUT_MAX_CHARS ? joinedFull.slice(-KB_INPUT_MAX_CHARS) : joinedFull;
  if (!joined) return { content: '', ownerMessageCount: 0 };

  const raw = (
    await llmChat({
      model: llmModel(),
      temperature: 0.2,
      max_tokens: 1400,
      messages: [
        { role: 'system', content: DISTILL_SYSTEM },
        { role: 'user', content: `Сообщения менеджера из переписок:\n${joined}` },
      ],
    })
  ).trim();

  return { content: raw.slice(0, KB_MAX_CHARS), ownerMessageCount: cleaned.length };
}

/** Upsert the active KB (one document + one chunk). */
export async function saveKnowledgeBase(
  content: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const doc = await prisma.memoryDocument.upsert({
    where: {
      source_sourcePath_namespace: {
        source: KB_SOURCE,
        sourcePath: KB_PATH,
        namespace: KB_NAMESPACE,
      },
    },
    create: {
      source: KB_SOURCE,
      sourcePath: KB_PATH,
      namespace: KB_NAMESPACE,
      title: 'Knowledge base',
      contentHash: sha256(content),
      tags: [],
      metadata: metadata as any,
    },
    update: {
      contentHash: sha256(content),
      metadata: metadata as any,
    },
  });

  await prisma.memoryChunk.upsert({
    where: { documentId_chunkIndex: { documentId: doc.id, chunkIndex: 0 } },
    create: {
      documentId: doc.id,
      namespace: KB_NAMESPACE,
      chunkIndex: 0,
      text: content,
      textHash: sha256(content),
      embedding: [],
      tags: [],
    },
    update: { text: content, textHash: sha256(content) },
  });

  invalidateKnowledgeBaseCache();
}

let cache: { text: string | null; at: number } | null = null;

export function invalidateKnowledgeBaseCache(): void {
  cache = null;
}

/**
 * The active KB text (or null), cached for KB_CACHE_TTL_MS so it isn't fetched
 * on every reply. Best-effort: a DB error keeps the last cached value.
 */
export async function getActiveKnowledgeBase(): Promise<string | null> {
  const now = Date.now();
  if (cache && now - cache.at < KB_CACHE_TTL_MS) return cache.text;
  try {
    const doc = await prisma.memoryDocument.findFirst({
      where: { namespace: KB_NAMESPACE },
      orderBy: { updatedAt: 'desc' },
      include: { chunks: { orderBy: { chunkIndex: 'asc' }, take: 1 } },
    });
    // A KB document can be disabled from the admin panel (spec §2) so a stale/
    // wrong knowledge base stops influencing replies without deleting it.
    const disabled = (doc?.metadata as { disabled?: boolean } | null)?.disabled === true;
    const text = disabled ? null : doc?.chunks?.[0]?.text?.trim() || null;
    cache = { text, at: now };
    return text;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'getActiveKnowledgeBase failed');
    return cache?.text ?? null;
  }
}

export interface KnowledgeBaseOverview {
  present: boolean;
  chars: number;
  updatedAt: string | null;
  metadata: Record<string, unknown> | null;
}

export async function getKnowledgeBaseOverview(): Promise<KnowledgeBaseOverview> {
  const doc = await prisma.memoryDocument.findFirst({
    where: { namespace: KB_NAMESPACE },
    orderBy: { updatedAt: 'desc' },
    include: { chunks: { orderBy: { chunkIndex: 'asc' }, take: 1 } },
  });
  const text = doc?.chunks?.[0]?.text ?? '';
  return {
    present: Boolean(text),
    chars: text.length,
    updatedAt: doc?.updatedAt ? doc.updatedAt.toISOString() : null,
    metadata: (doc?.metadata as Record<string, unknown> | null) ?? null,
  };
}
