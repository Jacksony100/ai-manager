import { existsSync, readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { requireAdminToken } from './adminAuth';
import { getBriefSettings, saveBriefSettings } from '../settings/settingsService';
import {
  createBriefTemplate,
  getActiveBriefTemplate,
  getBriefTemplateById,
  listBriefTemplates,
  readBriefTemplateBuffer,
  setActiveBriefTemplate,
} from '../agent/brief/briefTemplateService';
import {
  getBriefRequestByConversation,
  markBriefReviewed,
  regenerateDossier,
  sendBriefToConversation,
} from '../agent/brief/briefService';

/**
 * Brief workflow admin API (spec §3.1, §5.3). Manages the active DOCX template,
 * sends the brief to a conversation, and exposes the parsed result / dossier for
 * the operator UI. Auth via the admin bearer token; template + filled files are
 * served from disk through authenticated routes.
 */
/** Remove control chars, quotes and backslashes so a client-supplied filename cannot inject headers. */
function safeAttachmentName(name: string | null | undefined, fallback: string): string {
  const cleaned = String(name == null ? '' : name)
    .split('')
    .filter((ch) => {
      const c = ch.charCodeAt(0);
      return c >= 0x20 && c !== 0x22 && c !== 0x5c;
    })
    .join('')
    .trim()
    .slice(0, 200);
  return cleaned || fallback;
}

export async function briefRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  // --- Settings ---
  app.get('/admin/brief/settings', async () => ({ ok: true, settings: await getBriefSettings() }));

  app.patch('/admin/brief/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.body || typeof req.body !== 'object') {
      return reply.code(400).send({ ok: false, error: 'body must be an object' });
    }
    try {
      const settings = await saveBriefSettings(req.body as Record<string, unknown>);
      return { ok: true, settings };
    } catch (error) {
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : 'invalid settings' });
    }
  });

  // --- Templates ---
  app.get('/admin/brief/templates', async () => ({ ok: true, templates: await listBriefTemplates() }));

  app.get('/admin/brief/templates/active', async () => ({ ok: true, template: await getActiveBriefTemplate() }));

  app.post('/admin/brief/templates', async (req: FastifyRequest, reply: FastifyReply) => {
    const uploaded = await (req as any)
      .file?.({ limits: { fileSize: env.BRIEF_UPLOAD_MAX_MB * 1024 * 1024 } })
      .catch(() => null);
    if (!uploaded) return reply.code(400).send({ ok: false, error: 'Файл не передан (multipart form-data)' });
    let buffer: Buffer;
    try {
      buffer = await uploaded.toBuffer();
    } catch {
      return reply.code(413).send({ ok: false, error: `Файл больше лимита ${env.BRIEF_UPLOAD_MAX_MB} МБ` });
    }
    const fields = (uploaded.fields ?? {}) as Record<string, { value?: string } | undefined>;
    const name = fields.name?.value || uploaded.filename || 'Бриф';
    const template = await createBriefTemplate({
      name,
      buffer,
      fileName: uploaded.filename || 'brief.docx',
      mimeType: uploaded.mimetype ?? undefined,
      makeActive: fields.makeActive?.value !== 'false',
    });
    return { ok: true, template };
  });

  app.post('/admin/brief/templates/:id/activate', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const template = await setActiveBriefTemplate(id);
    if (!template) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, template };
  });

  app.get('/admin/brief/templates/:id/file', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const template = await getBriefTemplateById(id);
    if (!template) return reply.code(404).send({ ok: false, error: 'not found' });
    const buffer = readBriefTemplateBuffer(template);
    if (!buffer) return reply.code(404).send({ ok: false, error: 'file missing' });
    reply.header('Content-Type', template.mimeType || 'application/octet-stream');
    reply.header('Content-Disposition', `attachment; filename="${safeAttachmentName(template.fileName, 'brief.docx')}"`);
    return reply.send(buffer);
  });

  // --- Send the brief to a conversation (spec §1.3) ---
  app.post('/admin/brief/send', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = z
      .object({
        conversationId: z.string(),
        chatId: z.string(),
        businessConnectionId: z.string(),
        leadId: z.string().optional(),
        templateId: z.string().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });

    const result = await sendBriefToConversation({
      conversationId: parsed.data.conversationId,
      chatId: parsed.data.chatId,
      businessConnectionId: parsed.data.businessConnectionId,
      leadId: parsed.data.leadId ?? null,
      templateId: parsed.data.templateId ?? null,
    });

    if (!result.ok) {
      // Surface "no active template" / send failure as a warning alert (spec §4).
      await prisma.urgentAlert
        .create({
          data: {
            leadId: parsed.data.leadId ?? null,
            severity: 'warning',
            reason:
              result.reason === 'no_active_template'
                ? 'Не удалось отправить бриф: нет активного шаблона'
                : `Не удалось отправить бриф (${result.reason})`,
            trigger: 'system_error',
            status: 'open',
          },
        })
        .catch(() => undefined);
      return reply.code(409).send(result);
    }
    return result;
  });

  // --- Brief requests / parsed result ---
  app.get('/admin/brief/requests', async (req: FastifyRequest) => {
    const q = req.query as { conversationId?: string; leadId?: string; take?: string };
    if (q.conversationId) {
      return { ok: true, request: await getBriefRequestByConversation(q.conversationId) };
    }
    const take = Math.min(Number(q.take) || 50, 200);
    const requests = await prisma.briefRequest.findMany({
      where: { ...(q.leadId ? { leadId: q.leadId } : {}) },
      orderBy: { createdAt: 'desc' },
      take,
    });
    return { ok: true, requests };
  });

  app.get('/admin/brief/requests/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const request = await prisma.briefRequest.findUnique({ where: { id } }).catch(() => null);
    if (!request) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, request };
  });

  app.get('/admin/brief/requests/:id/file', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const request = await prisma.briefRequest.findUnique({ where: { id } }).catch(() => null);
    if (!request?.originalFilePath || !existsSync(request.originalFilePath)) {
      return reply.code(404).send({ ok: false, error: 'not found' });
    }
    reply.header('Content-Type', request.originalMimeType || 'application/octet-stream');
    reply.header('Content-Disposition', `attachment; filename="${safeAttachmentName(request.originalFileName, 'brief.docx')}"`);
    return reply.send(readFileSync(request.originalFilePath));
  });

  app.post('/admin/brief/requests/:id/reparse', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const request = await regenerateDossier(id);
    if (!request) return reply.code(404).send({ ok: false, error: 'not found or not parsed yet' });
    return { ok: true, request };
  });

  app.post('/admin/brief/requests/:id/review', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const request = await markBriefReviewed(id);
    if (!request) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, request };
  });

  logger.debug('brief admin routes registered');
}
