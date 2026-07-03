import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdminToken } from './adminAuth';
import {
  getAiSettings,
  getAiStyleSettings,
  getPaymentSettingsView,
  saveAiSettings,
  saveAiStyleSettings,
  savePaymentSettings,
} from '../settings/settingsService';
import { getTemplates, saveTemplate } from '../settings/templates';

/**
 * AI-manager settings, payment settings and message templates admin API
 * (spec §7, §11, §12). Secrets are never returned/accepted here — the YooKassa
 * secret stays in env; the payment view exposes only a `yookassaSecretConfigured`
 * boolean.
 */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  // --- AI-manager settings ---
  app.get('/admin/ai-manager/settings', async () => {
    return { ok: true, settings: await getAiSettings() };
  });

  app.patch('/admin/ai-manager/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.body || typeof req.body !== 'object') {
      return reply.code(400).send({ ok: false, error: 'body must be an object' });
    }
    try {
      const settings = await saveAiSettings(req.body as Record<string, unknown>);
      return { ok: true, settings };
    } catch (error) {
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : 'invalid settings' });
    }
  });

  // --- Message templates ---
  app.get('/admin/ai-manager/templates', async () => {
    return { ok: true, templates: await getTemplates() };
  });

  app.patch('/admin/ai-manager/templates/:key', async (req: FastifyRequest, reply: FastifyReply) => {
    const { key } = req.params as { key: string };
    const parsed = z
      .object({
        title: z.string().max(200).optional(),
        body: z.string().max(4000).optional(),
        isActive: z.boolean().optional(),
        sortOrder: z.coerce.number().int().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const template = await saveTemplate(key, parsed.data);
    return { ok: true, template };
  });

  // --- Client-message style-guard settings (spec §2) ---
  app.get('/admin/ai-style/settings', async () => {
    return { ok: true, settings: await getAiStyleSettings() };
  });

  app.patch('/admin/ai-style/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.body || typeof req.body !== 'object') {
      return reply.code(400).send({ ok: false, error: 'body must be an object' });
    }
    try {
      const settings = await saveAiStyleSettings(req.body as Record<string, unknown>);
      return { ok: true, settings };
    } catch (error) {
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : 'invalid settings' });
    }
  });

  // --- Payment settings ---
  app.get('/admin/payments/settings', async () => {
    return { ok: true, settings: await getPaymentSettingsView() };
  });

  app.patch('/admin/payments/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.body || typeof req.body !== 'object') {
      return reply.code(400).send({ ok: false, error: 'body must be an object' });
    }
    try {
      const settings = await savePaymentSettings(req.body as Record<string, unknown>);
      return { ok: true, settings };
    } catch (error) {
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : 'invalid settings' });
    }
  });
}
