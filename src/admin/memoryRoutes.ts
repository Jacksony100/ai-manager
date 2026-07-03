import { closeSync, createWriteStream, mkdtempSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import unzipper from 'unzipper';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env, ownerAliases } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { analyzeImport, commitImport } from '../ingestion/importer';
import { streamOwnerMessagesFromJson } from '../ingestion/streamingTelegramJson';
import {
  distillKnowledgeBase,
  getKnowledgeBaseOverview,
  invalidateKnowledgeBaseCache,
  saveKnowledgeBase,
} from '../memory/knowledgeBase';
import { requireAdminToken } from './adminAuth';

/** First non-whitespace character of a file (peek, no full read). */
function peekFirstChar(filePath: string): string {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(64);
    const n = readSync(fd, buf, 0, 64, 0);
    return buf.subarray(0, n).toString('utf8').trimStart().charAt(0);
  } finally {
    closeSync(fd);
  }
}

interface ExtractedExport {
  inputPath: string;
  detected: string; // json | html | txt | auto
}

function extFromName(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.zip')) return '.zip';
  if (lower.endsWith('.json')) return '.json';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return '.html';
  if (lower.endsWith('.txt')) return '.txt';
  return '.bin';
}

/**
 * Extract the best export from a .zip using streaming (unzipper reads the
 * central directory via random access and decompresses one entry at a time, so
 * a 300 MB zip never lands fully in memory). Preference:
 * result.json > *.json > all messages*.html concatenated > *.html > *.txt.
 */
async function extractZip(zipPath: string, tmp: string): Promise<ExtractedExport> {
  const dir = await unzipper.Open.file(zipPath);
  const files = dir.files.filter((f) => f.type === 'File');
  const byRe = (re: RegExp) =>
    files.filter((f) => re.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));

  const jsonEntry = byRe(/(^|\/)result\.json$/i)[0] ?? byRe(/\.json$/i)[0];
  if (jsonEntry) {
    const out = path.join(tmp, 'export.json');
    await pipeline(jsonEntry.stream(), createWriteStream(out));
    return { inputPath: out, detected: 'json' };
  }

  const messagePages = byRe(/(^|\/)messages\d*\.html?$/i);
  const htmlEntries = messagePages.length > 0 ? messagePages : byRe(/\.html?$/i);
  if (htmlEntries.length > 0) {
    const out = path.join(tmp, 'export.html');
    const ws = createWriteStream(out);
    for (const entry of htmlEntries) {
      // Each HTML page is small (a few MB); buffer per-entry, not the whole zip.
      const buf = await entry.buffer();
      ws.write(buf);
      ws.write('\n');
    }
    await new Promise<void>((resolve, reject) => ws.end((err?: Error | null) => (err ? reject(err) : resolve())));
    return { inputPath: out, detected: 'html' };
  }

  const txtEntry = byRe(/\.txt$/i)[0];
  if (txtEntry) {
    const out = path.join(tmp, 'export.txt');
    await pipeline(txtEntry.stream(), createWriteStream(out));
    return { inputPath: out, detected: 'txt' };
  }

  throw new Error('В zip не найдено result.json / *.json / *.html / *.txt');
}

function isTooLargeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string })?.code ?? '';
  return /too large|FST_REQ_FILE_TOO_LARGE|FST_FILES_LIMIT|reached (the )?file size/i.test(
    `${code} ${message}`,
  );
}

export async function memoryRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/memory/overview', async () => {
    const [chats, messages, examples, kb] = await Promise.all([
      prisma.importedChat.count(),
      prisma.importedMessage.count(),
      prisma.conversationExample.count(),
      getKnowledgeBaseOverview(),
    ]);
    return { ok: true, overview: { chats, messages, examples, kb } };
  });

  // --- Memory management (spec §2): view / disable / delete / purge ---
  // Lists active knowledge documents with source + date so the operator can see
  // and remove stale/irrelevant context (e.g. an old, wrong offer set).
  app.get('/admin/memory/documents', async (req: FastifyRequest) => {
    const q = req.query as { namespace?: string };
    const docs = await prisma.memoryDocument.findMany({
      where: { ...(q.namespace ? { namespace: q.namespace } : {}) },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { chunks: true } }, chunks: { select: { text: true }, take: 1, orderBy: { chunkIndex: 'asc' } } },
      take: 200,
    });
    return {
      ok: true,
      documents: docs.map((d) => ({
        id: d.id,
        namespace: d.namespace,
        title: d.title,
        source: d.source,
        updatedAt: d.updatedAt,
        chunks: d._count.chunks,
        chars: d.chunks[0]?.text?.length ?? 0,
        disabled: (d.metadata as { disabled?: boolean } | null)?.disabled === true,
      })),
    };
  });

  // Enable/disable a knowledge document without deleting it.
  app.patch('/admin/memory/documents/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const disabled = Boolean((req.body as { disabled?: boolean } | undefined)?.disabled);
    const existing = await prisma.memoryDocument.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ ok: false, error: 'not found' });
    const metadata = { ...((existing.metadata as Record<string, unknown> | null) ?? {}), disabled };
    await prisma.memoryDocument.update({ where: { id }, data: { metadata: metadata as any } });
    invalidateKnowledgeBaseCache();
    return { ok: true, disabled };
  });

  app.delete('/admin/memory/documents/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const done = await prisma.memoryDocument.delete({ where: { id } }).catch(() => null);
    if (!done) return reply.code(404).send({ ok: false, error: 'not found' });
    invalidateKnowledgeBaseCache();
    return { ok: true, deleted: true };
  });

  // Purge memory (spec §2 cleanup): remove the distilled KB and/or the raw
  // imported corpus so old/irrelevant context (e.g. previous "cheats" offers)
  // can never resurface in replies. scope: kb | imported | all.
  app.post('/admin/memory/purge', async (req: FastifyRequest, reply: FastifyReply) => {
    const scope = (req.body as { scope?: string } | undefined)?.scope ?? 'all';
    if (!['kb', 'imported', 'all'].includes(scope)) {
      return reply.code(400).send({ ok: false, error: 'scope must be kb | imported | all' });
    }
    const result: Record<string, number> = {};
    if (scope === 'kb' || scope === 'all') {
      const del = await prisma.memoryDocument.deleteMany({ where: { namespace: 'kb' } });
      result.knowledgeDocuments = del.count;
      invalidateKnowledgeBaseCache();
    }
    if (scope === 'imported' || scope === 'all') {
      const [ex, msg, chat, style] = await prisma.$transaction([
        prisma.conversationExample.deleteMany({}),
        prisma.importedMessage.deleteMany({}),
        prisma.importedChat.deleteMany({}),
        prisma.styleChunk.deleteMany({}),
      ]);
      result.conversationExamples = ex.count;
      result.importedMessages = msg.count;
      result.importedChats = chat.count;
      result.styleChunks = style.count;
    }
    logger.info({ scope, result }, 'memory purged');
    return { ok: true, scope, result };
  });

  app.post('/admin/memory/import/telegram', async (req: FastifyRequest, reply: FastifyReply) => {
    const uploaded = await (req as any).file?.();
    if (!uploaded) {
      return reply.code(400).send({ ok: false, error: 'Файл не передан (ожидается multipart form-data)' });
    }

    const filename: string = uploaded.filename || 'upload';
    const ext = extFromName(filename);
    const tmp = mkdtempSync(path.join(tmpdir(), 'ai-manager-import-'));

    try {
      // Stream the upload straight to disk — never buffer the whole file.
      const uploadPath = path.join(tmp, `upload${ext}`);
      try {
        await pipeline(uploaded.file, createWriteStream(uploadPath));
      } catch (streamError) {
        if (isTooLargeError(streamError) || uploaded.file?.truncated) {
          return reply.code(413).send({
            ok: false,
            error: `Файл больше лимита ${env.MEMORY_UPLOAD_MAX_MB} МБ. Увеличь лимит или загрузи выгрузку без медиа / отдельные чаты.`,
          });
        }
        throw streamError;
      }
      if (uploaded.file?.truncated) {
        return reply.code(413).send({
          ok: false,
          error: `Файл больше лимита ${env.MEMORY_UPLOAD_MAX_MB} МБ. Увеличь лимит или загрузи выгрузку без медиа / отдельные чаты.`,
        });
      }

      const extracted: ExtractedExport =
        ext === '.zip'
          ? await extractZip(uploadPath, tmp)
          : { inputPath: uploadPath, detected: ext === '.bin' ? 'auto' : ext.slice(1) };

      const isJson =
        extracted.detected === 'json' ||
        (extracted.detected === 'auto' && peekFirstChar(extracted.inputPath) === '{');

      // ---- JSON: streamed ingest, any size, ~constant memory ----
      if (isJson) {
        const streamed = await streamOwnerMessagesFromJson(
          extracted.inputPath,
          ownerAliases(),
          env.IMPORT_REDACT_LEVEL,
          { windowChars: 90_000 },
        );
        const distilled = await distillKnowledgeBase(streamed.ownerTexts);
        if (distilled.content) {
          await saveKnowledgeBase(distilled.content, {
            importedAt: new Date().toISOString(),
            chats: streamed.chats,
            messages: streamed.messages,
            examples: 0,
            ownerMessages: streamed.ownerMessages,
            filename,
          });
        }
        logger.info(
          { detected: 'json', mode: 'stream', chats: streamed.chats, messages: streamed.messages, kbChars: distilled.content.length },
          'memory import: telegram export ingested (streaming)',
        );
        return {
          ok: true,
          detected: 'json',
          stats: {
            chats: streamed.chats,
            messages: streamed.messages,
            examples: 0,
            redactionFindings: 0,
            ownerMessages: streamed.ownerMessages,
            kbChars: distilled.content.length,
          },
          kbPreview: distilled.content.slice(0, 700),
        };
      }

      // ---- HTML / txt: file-based parse (bounded by the parse-size guard) ----
      const bytes = statSync(extracted.inputPath).size;
      const maxBytes = env.MEMORY_PARSE_MAX_MB * 1024 * 1024;
      if (bytes > maxBytes) {
        return reply.code(413).send({
          ok: false,
          error: `Разобранный экспорт слишком большой (${Math.round(bytes / 1048576)} МБ, лимит ${env.MEMORY_PARSE_MAX_MB} МБ). Экспортируй JSON (обрабатывается потоком, без лимита) или отдельные чаты.`,
        });
      }

      const analysis = analyzeImport({
        inputPath: extracted.inputPath,
        ownerAliases: ownerAliases(),
        redactLevel: env.IMPORT_REDACT_LEVEL,
        limit: env.MEMORY_IMPORT_MAX_MESSAGES,
      });
      const committed = await commitImport(analysis);

      const ownerMessages = analysis.chats.flatMap((chat) =>
        chat.messages.filter((m) => m.parsed.direction === 'owner').map((m) => m.textRedacted),
      );
      const distilled = await distillKnowledgeBase(ownerMessages);
      if (distilled.content) {
        await saveKnowledgeBase(distilled.content, {
          importedAt: new Date().toISOString(),
          chats: committed.importedChats,
          messages: committed.importedMessages,
          examples: committed.conversationExamples,
          ownerMessages: distilled.ownerMessageCount,
          filename,
        });
      }

      logger.info(
        {
          detected: extracted.detected,
          chats: committed.importedChats,
          messages: committed.importedMessages,
          examples: committed.conversationExamples,
          kbChars: distilled.content.length,
        },
        'memory import: telegram export ingested',
      );

      return {
        ok: true,
        detected: extracted.detected,
        stats: {
          chats: committed.importedChats,
          messages: committed.importedMessages,
          examples: committed.conversationExamples,
          redactionFindings: committed.redactionFindings,
          ownerMessages: distilled.ownerMessageCount,
          kbChars: distilled.content.length,
        },
        kbPreview: distilled.content.slice(0, 700),
      };
    } catch (error) {
      if (isTooLargeError(error)) {
        return reply.code(413).send({
          ok: false,
          error: `Файл больше лимита ${env.MEMORY_UPLOAD_MAX_MB} МБ.`,
        });
      }
      logger.warn({ err: error instanceof Error ? error.message : error }, 'memory import failed');
      return reply
        .code(400)
        .send({ ok: false, error: error instanceof Error ? error.message : 'Не удалось разобрать файл' });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
}
