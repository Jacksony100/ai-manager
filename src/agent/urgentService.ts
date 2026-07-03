import { prisma as defaultPrisma } from '../db/prisma';
import { notifyUrgentAlert } from '../admin/adminNotifier';
import { severityRank, type UrgentSettings } from '../settings/settingsService';
import type { UrgencyResult } from './urgentDetector';

/**
 * UrgentAlert persistence + de-duplication + admin notification (spec §12). An
 * identical trigger for one lead within the dedup window updates the open alert
 * instead of spamming a new one / a new Telegram push. Every function takes
 * injectable deps so it can be unit-tested with a mocked Prisma / notifier.
 */

export interface UrgentDeps {
  prisma?: any;
  notify?: typeof notifyUrgentAlert;
}

export interface RecordUrgentAlertInput {
  urgency: UrgencyResult;
  settings: UrgentSettings;
  leadId?: string | null;
  messageId?: string | null;
  clientName?: string | null;
  messagePreview?: string | null;
}

export interface RecordUrgentAlertResult {
  alert: any;
  created: boolean;
  notified: boolean;
}

export async function recordUrgentAlert(
  input: RecordUrgentAlertInput,
  deps: UrgentDeps = {},
): Promise<RecordUrgentAlertResult> {
  const prisma = deps.prisma ?? defaultPrisma;
  const notify = deps.notify ?? notifyUrgentAlert;
  const { urgency, settings } = input;

  const preview = input.messagePreview?.slice(0, 400) ?? null;

  // De-dup: an OPEN/ACKNOWLEDGED alert with the same lead + trigger inside the
  // window is refreshed, not duplicated. Skip dedup when there's no lead.
  if (input.leadId) {
    const since = new Date(Date.now() - settings.urgentDedupWindowMinutes * 60_000);
    const existing = await prisma.urgentAlert.findFirst({
      where: {
        leadId: input.leadId,
        trigger: urgency.trigger,
        status: { in: ['open', 'acknowledged'] },
        createdAt: { gte: since },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      const severity =
        severityRank(urgency.severity) > severityRank(existing.severity)
          ? urgency.severity
          : existing.severity;
      const alert = await prisma.urgentAlert.update({
        where: { id: existing.id },
        data: {
          severity,
          reason: urgency.reason,
          messagePreview: preview,
          messageId: input.messageId ?? existing.messageId,
        },
      });
      return { alert, created: false, notified: false };
    }
  }

  const willNotify = urgency.shouldNotifyAdmin && settings.urgentTelegramEnabled;
  const alert = await prisma.urgentAlert.create({
    data: {
      leadId: input.leadId ?? null,
      messageId: input.messageId ?? null,
      severity: urgency.severity,
      reason: urgency.reason,
      trigger: urgency.trigger,
      status: 'open',
      clientName: input.clientName ?? null,
      messagePreview: preview,
      payload: { shouldPauseAutopilot: urgency.shouldPauseAutopilot } as any,
      notifiedAt: willNotify ? new Date() : null,
    },
  });

  await prisma.botEvent
    .create({
      data: {
        leadId: input.leadId ?? null,
        type: 'urgent_alert',
        payload: {
          alertId: alert.id,
          severity: urgency.severity,
          trigger: urgency.trigger,
          reason: urgency.reason,
        } as any,
      },
    })
    .catch(() => undefined);

  let notified = false;
  if (willNotify) {
    notified = await notify({
      alertId: alert.id,
      leadId: input.leadId ?? null,
      severity: urgency.severity,
      trigger: urgency.trigger,
      reason: urgency.reason,
      client: input.clientName ?? null,
      message: input.messagePreview ?? null,
    }).catch(() => false);
  }

  return { alert, created: true, notified };
}

// ---------------------------------------------------------------------------
// Admin listing / actions (spec §13)
// ---------------------------------------------------------------------------
export async function listUrgentAlerts(
  params: { status?: string; severity?: string; take?: number } = {},
  deps: UrgentDeps = {},
): Promise<any[]> {
  const prisma = deps.prisma ?? defaultPrisma;
  const take = Math.min(params.take ?? 100, 300);
  return prisma.urgentAlert.findMany({
    where: {
      ...(params.status ? { status: params.status } : {}),
      ...(params.severity ? { severity: params.severity } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take,
    include: {
      lead: {
        select: { id: true, firstName: true, lastName: true, username: true, status: true },
      },
    },
  });
}

/** Count of OPEN urgent/critical alerts — drives the red panel badge (spec §13.2). */
export async function countOpenUrgent(deps: UrgentDeps = {}): Promise<number> {
  const prisma = deps.prisma ?? defaultPrisma;
  try {
    return await prisma.urgentAlert.count({
      where: { status: 'open', severity: { in: ['urgent', 'critical'] } },
    });
  } catch {
    return 0;
  }
}

export async function acknowledgeUrgentAlert(id: string, deps: UrgentDeps = {}): Promise<any | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.urgentAlert
    .update({ where: { id }, data: { status: 'acknowledged', acknowledgedAt: new Date() } })
    .catch(() => null);
}

export async function resolveUrgentAlert(id: string, deps: UrgentDeps = {}): Promise<any | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.urgentAlert
    .update({ where: { id }, data: { status: 'resolved', resolvedAt: new Date() } })
    .catch(() => null);
}
