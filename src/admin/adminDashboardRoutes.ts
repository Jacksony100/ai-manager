import type { Queue } from 'bullmq';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma as defaultPrisma } from '../db/prisma';
import { getOutboundQueue, type OutboundJobData } from '../queues/messageQueue';
import { requireAdminToken } from './adminAuth';

// ---------------------------------------------------------------------------
// Dashboard / observability endpoints for the admin panel. Read-mostly (one
// write action: toggling autopilot per business connection). Every handler
// delegates to a small exported function that accepts injectable deps, so
// it can be unit tested with a mocked Prisma client — same pattern as
// payments/yookassaWebhook.ts and telegram/telegramBusinessAdapter.ts.
// ---------------------------------------------------------------------------

const ALL_LEAD_STATUSES = [
  'new',
  'qualifying',
  'brief_in_progress',
  'brief_ready',
  'offer_ready',
  'payment_sent',
  'paid',
  'human_needed',
  'human_takeover',
  'rejected',
  'blocked',
] as const;

export interface DashboardDeps {
  prisma?: any;
}

export interface QueueDeps {
  queue?: Pick<Queue<OutboundJobData>, 'getJobCounts' | 'getJobs'>;
}

/**
 * Start of "today" / rolling 7-day / month-to-date boundaries, shifted by
 * DASHBOARD_TZ_OFFSET_MINUTES so "today's revenue" matches Owner's actual
 * calendar day instead of always being UTC. Defaults to 0 (UTC) — set the
 * env var to your local offset (e.g. 180 for Moscow) if it should follow a
 * different timezone than the server's.
 */
function dayBoundaries(now: Date, offsetMinutes: number) {
  const shifted = new Date(now.getTime() + offsetMinutes * 60_000);
  const localMidnight = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()),
  );
  const todayStart = new Date(localMidnight.getTime() - offsetMinutes * 60_000);
  const weekStart = new Date(todayStart.getTime() - 6 * 24 * 60 * 60_000);
  const monthStartLocal = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1));
  const monthStart = new Date(monthStartLocal.getTime() - offsetMinutes * 60_000);
  return { todayStart, weekStart, monthStart };
}

export interface OverviewStats {
  leadsByStatus: Record<string, number>;
  leadsToday: number;
  leadsThisWeek: number;
  revenue: { today: number; week: number; month: number; allTime: number };
  paymentsSucceededToday: number;
  pendingApprovals: number;
  needsAttention: number;
  /** Open urgent/critical intervention alerts (spec §13.2) — drives the red badge. */
  urgentOpen: number;
  failedJobsLast24h: number;
  autopilot: { globalEnabled: boolean; defaultMode: string; delayMode: string };
  generatedAt: string;
}

export async function getOverviewStats(deps: DashboardDeps = {}): Promise<OverviewStats> {
  const prisma = deps.prisma ?? defaultPrisma;
  const now = new Date();
  const { todayStart, weekStart, monthStart } = dayBoundaries(now, env.DASHBOARD_TZ_OFFSET_MINUTES);
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);

  const [
    statusGroups,
    leadsToday,
    leadsThisWeek,
    revenueToday,
    revenueWeek,
    revenueMonth,
    revenueAllTime,
    paymentsSucceededToday,
    pendingApprovals,
    needsAttention,
    failedJobsLast24h,
  ] = await Promise.all([
    prisma.lead.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.lead.count({ where: { createdAt: { gte: todayStart } } }),
    prisma.lead.count({ where: { createdAt: { gte: weekStart } } }),
    prisma.payment.aggregate({
      _sum: { amountRub: true },
      where: { status: 'succeeded', paidAt: { gte: todayStart } },
    }),
    prisma.payment.aggregate({
      _sum: { amountRub: true },
      where: { status: 'succeeded', paidAt: { gte: weekStart } },
    }),
    prisma.payment.aggregate({
      _sum: { amountRub: true },
      where: { status: 'succeeded', paidAt: { gte: monthStart } },
    }),
    prisma.payment.aggregate({ _sum: { amountRub: true }, where: { status: 'succeeded' } }),
    prisma.payment.count({ where: { status: 'succeeded', paidAt: { gte: todayStart } } }),
    prisma.humanApproval.count({ where: { status: 'pending' } }),
    prisma.lead.count({ where: { status: { in: ['human_needed', 'human_takeover'] } } }),
    prisma.delayedJobLog.count({ where: { status: 'failed', updatedAt: { gte: dayAgo } } }),
  ]);

  const leadsByStatus: Record<string, number> = Object.fromEntries(
    ALL_LEAD_STATUSES.map((status) => [status, 0]),
  );
  for (const group of statusGroups as Array<{ status: string; _count: { _all: number } }>) {
    leadsByStatus[group.status] = group._count._all;
  }

  // Guarded separately: the UrgentAlert table may be absent in older DBs and is
  // not part of every test's mocked Prisma — a miss degrades to 0, never throws.
  let urgentOpen = 0;
  try {
    urgentOpen = await prisma.urgentAlert.count({
      where: { status: 'open', severity: { in: ['urgent', 'critical'] } },
    });
  } catch {
    urgentOpen = 0;
  }

  return {
    leadsByStatus,
    leadsToday,
    leadsThisWeek,
    revenue: {
      today: revenueToday._sum.amountRub ?? 0,
      week: revenueWeek._sum.amountRub ?? 0,
      month: revenueMonth._sum.amountRub ?? 0,
      allTime: revenueAllTime._sum.amountRub ?? 0,
    },
    paymentsSucceededToday,
    pendingApprovals,
    needsAttention,
    urgentOpen,
    failedJobsLast24h,
    autopilot: {
      globalEnabled: env.BOT_AUTOPILOT_ENABLED,
      defaultMode: env.BOT_DEFAULT_MODE,
      delayMode: env.BOT_DELAY_MODE,
    },
    generatedAt: now.toISOString(),
  };
}

export async function listApprovals(
  params: { status?: string; take?: number },
  deps: DashboardDeps = {},
) {
  const prisma = deps.prisma ?? defaultPrisma;
  const take = Math.min(params.take ?? 50, 200);
  return prisma.humanApproval.findMany({
    where: params.status ? { status: params.status } : undefined,
    orderBy: { createdAt: 'desc' },
    take,
    include: {
      lead: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          username: true,
          status: true,
          telegramChatId: true,
        },
      },
    },
  });
}

export async function listPayments(
  params: { status?: string; take?: number },
  deps: DashboardDeps = {},
) {
  const prisma = deps.prisma ?? defaultPrisma;
  const take = Math.min(params.take ?? 50, 200);
  return prisma.payment.findMany({
    where: params.status ? { status: params.status } : undefined,
    orderBy: { createdAt: 'desc' },
    take,
    include: {
      lead: { select: { id: true, firstName: true, lastName: true, username: true } },
      offer: { select: { title: true, productCode: true } },
    },
  });
}

export async function listEvents(
  params: { type?: string; leadId?: string; take?: number },
  deps: DashboardDeps = {},
) {
  const prisma = deps.prisma ?? defaultPrisma;
  const take = Math.min(params.take ?? 50, 200);
  return prisma.botEvent.findMany({
    where: {
      ...(params.type ? { type: params.type } : {}),
      ...(params.leadId ? { leadId: params.leadId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take,
  });
}

export async function listConnections(deps: DashboardDeps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.accountConnection.findMany({ orderBy: { updatedAt: 'desc' } });
}

export async function setConnectionAutopilot(
  id: string,
  enabled: boolean,
  deps: DashboardDeps = {},
) {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.accountConnection
    .update({ where: { id }, data: { autopilotEnabled: enabled } })
    .catch(() => null);
}

export interface QueueHealth {
  counts: Record<string, number>;
  recentFailed: Array<{
    id?: string;
    leadId?: string;
    chatId?: string;
    failedReason?: string;
    attemptsMade?: number;
    timestamp?: number;
  }>;
}

export interface RetryQueueDeps {
  queue?: { getJob: (id: string) => Promise<{ retry: () => Promise<void> } | null | undefined> };
}

/**
 * Manual DLQ retry: re-enqueue one failed outbound job by id (spec §P2.4).
 * Returns notFound for unknown ids; a job in a non-failed state makes BullMQ
 * throw — surfaced as { ok: false, error } so the panel can show it.
 */
export async function retryFailedJob(
  id: string,
  deps: RetryQueueDeps = {},
): Promise<{ ok: boolean; notFound?: boolean; error?: string }> {
  const queue = deps.queue ?? (getOutboundQueue() as unknown as NonNullable<RetryQueueDeps['queue']>);
  const job = await queue.getJob(id);
  if (!job) return { ok: false, notFound: true };
  try {
    await job.retry();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getQueueHealth(deps: QueueDeps = {}): Promise<QueueHealth> {
  const queue = deps.queue ?? getOutboundQueue();
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed', 'paused');
  const failedJobs = await queue.getJobs(['failed'], 0, 10);
  return {
    counts,
    recentFailed: failedJobs.map((job) => ({
      id: job.id,
      leadId: job.data?.leadId,
      chatId: job.data?.chatId,
      failedReason: job.failedReason,
      attemptsMade: job.attemptsMade,
      timestamp: job.timestamp,
    })),
  };
}

const AutopilotBodySchema = z.object({ enabled: z.boolean() });

export async function adminDashboardRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/stats/overview', async () => ({ ok: true, stats: await getOverviewStats() }));

  app.get('/admin/approvals', async (req: FastifyRequest) => {
    const query = req.query as { status?: string; take?: string };
    const approvals = await listApprovals({ status: query.status, take: Number(query.take) || undefined });
    return { ok: true, approvals };
  });

  // NB: GET /admin/payments is served by paymentAdminRoutes (payments module),
  // which supports both ?leadId= and ?status= and includes the offer. Declaring
  // it here too crashed fastify boot (FST_ERR_DUPLICATED_ROUTE); the helper
  // `listPayments` stays exported for reuse/tests.

  app.get('/admin/events', async (req: FastifyRequest) => {
    const query = req.query as { type?: string; leadId?: string; take?: string };
    const events = await listEvents({
      type: query.type,
      leadId: query.leadId,
      take: Number(query.take) || undefined,
    });
    return { ok: true, events };
  });

  app.get('/admin/connections', async () => ({ ok: true, connections: await listConnections() }));

  app.post('/admin/connections/:id/autopilot', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = AutopilotBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const connection = await setConnectionAutopilot(id, parsed.data.enabled);
    if (!connection) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, connection };
  });

  app.post('/admin/jobs/:id/retry', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    try {
      const result = await retryFailedJob(id);
      if (result.notFound) return reply.code(404).send({ ok: false, error: 'job not found' });
      return result;
    } catch (error) {
      // Redis down — same graceful shape as /admin/queue/health.
      return reply
        .code(200)
        .send({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/admin/queue/health', async (_req: FastifyRequest, reply: FastifyReply) => {
    try {
      return { ok: true, queue: await getQueueHealth() };
    } catch (error) {
      // Redis/BullMQ being down must not break the rest of the dashboard —
      // surface it as a normal payload the UI can render as "unavailable".
      return reply.code(200).send({
        ok: true,
        queue: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
