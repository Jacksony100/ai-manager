import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdminToken } from './adminAuth';
import { getUrgentSettings, saveUrgentSettings } from '../settings/settingsService';
import {
  acknowledgeUrgentAlert,
  listUrgentAlerts,
  resolveUrgentAlert,
} from '../agent/urgentService';

/**
 * Urgent-intervention admin API (spec §10, §13): settings + the open-alert queue
 * with acknowledge / resolve actions. Bearer-token protected.
 */

const UrgentSettingsBodySchema = z.object({
  urgentNotificationsEnabled: z.boolean().optional(),
  urgentTelegramEnabled: z.boolean().optional(),
  urgentPanelBadgeEnabled: z.boolean().optional(),
  urgentSoundEnabled: z.boolean().optional(),
  urgentPauseAutopilotOnCritical: z.boolean().optional(),
  urgentSendClientHandoffMessage: z.boolean().optional(),
  urgentQuietHoursOverride: z.boolean().optional(),
  urgentMinSeverityToNotify: z.enum(['warning', 'urgent', 'critical']).optional(),
  urgentDedupWindowMinutes: z.coerce.number().int().min(1).max(1440).optional(),
  urgentRepeatedMessagesCount: z.coerce.number().int().min(2).max(20).optional(),
  urgentRepeatedMessagesWindowMinutes: z.coerce.number().int().min(1).max(240).optional(),
  urgentHotLeadBudgetRub: z.coerce.number().int().positive().nullable().optional(),
  urgentKeywords: z.array(z.string().max(80)).max(100).optional(),
});

export async function urgentRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/urgent/settings', async () => {
    return { ok: true, settings: await getUrgentSettings() };
  });

  app.patch('/admin/urgent/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = UrgentSettingsBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const settings = await saveUrgentSettings(parsed.data);
    return { ok: true, settings };
  });

  app.get('/admin/urgent-alerts', async (req: FastifyRequest) => {
    const q = req.query as { status?: string; severity?: string; take?: string };
    const alerts = await listUrgentAlerts({
      status: q.status,
      severity: q.severity,
      take: q.take ? Number(q.take) : undefined,
    });
    return { ok: true, alerts };
  });

  app.post('/admin/urgent-alerts/:id/ack', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const alert = await acknowledgeUrgentAlert(id);
    if (!alert) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, alert };
  });

  app.post('/admin/urgent-alerts/:id/resolve', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const alert = await resolveUrgentAlert(id);
    if (!alert) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, alert };
  });
}
