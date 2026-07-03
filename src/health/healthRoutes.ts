import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  env,
  isEmbeddingConfigured,
  isOpenAIConfigured,
  isYooKassaConfigured,
  llmModel,
  llmProvider,
} from '../config/env';
import { prisma } from '../db/prisma';
import { getOutboundQueue } from '../queues/messageQueue';
import { requireAdminToken } from '../admin/adminAuth';

/**
 * Health surface (spec §P2.1):
 *   GET /health         — legacy, kept as-is in app.ts
 *   GET /health/live    — process is up (no dependency checks)
 *   GET /health/ready   — DB + Redis/queue reachable; 503 when not
 *   GET /admin/system/health — extended panel view (admin token required)
 * Every check is failure-isolated: a dead Redis yields "error: ..." in the
 * payload instead of a crashed endpoint.
 */

interface QueueCheck {
  redis: 'ok' | string;
  counts: Record<string, number> | null;
}

async function checkDb(): Promise<'ok' | string> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return 'ok';
  } catch (error) {
    return `error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function checkQueue(): Promise<QueueCheck> {
  try {
    const counts = await getOutboundQueue().getJobCounts(
      'waiting',
      'active',
      'delayed',
      'failed',
      'paused',
    );
    return { redis: 'ok', counts: counts as Record<string, number> };
  } catch (error) {
    return {
      redis: `error: ${error instanceof Error ? error.message : String(error)}`,
      counts: null,
    };
  }
}

let cachedVersion: string | undefined;
function appVersion(): string {
  if (cachedVersion === undefined) {
    try {
      const raw = readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8');
      cachedVersion = String(JSON.parse(raw).version ?? 'unknown');
    } catch {
      cachedVersion = 'unknown';
    }
  }
  return cachedVersion;
}

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health/live', async () => ({ ok: true }));

  app.get('/health/ready', async (_req, reply) => {
    const [db, queue] = await Promise.all([checkDb(), checkQueue()]);
    const ready = db === 'ok' && queue.redis === 'ok';
    // Unauthenticated endpoint: expose only coarse ok|error booleans — never raw
    // DB/Redis error strings (may carry host/DSN details) or queue internals.
    // The full breakdown lives behind the admin token at /admin/system/health.
    return reply.code(ready ? 200 : 503).send({
      ok: ready,
      db: db === 'ok' ? 'ok' : 'error',
      redis: queue.redis === 'ok' ? 'ok' : 'error',
    });
  });
}

export async function adminSystemHealthRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/system/health', async () => {
    const [db, queue] = await Promise.all([checkDb(), checkQueue()]);
    return {
      ok: true,
      runtime: {
        version: appVersion(),
        uptimeSeconds: Math.round(process.uptime()),
        nodeEnv: env.NODE_ENV,
        publicBaseUrl: env.PUBLIC_BASE_URL,
      },
      db: { status: db },
      redis: { status: queue.redis },
      queue: { counts: queue.counts },
      llm: {
        provider: llmProvider(),
        model: llmModel(),
        configured: isOpenAIConfigured(),
        embeddingModel: env.EMBEDDING_MODEL,
        embeddingConfigured: isEmbeddingConfigured(),
      },
      telegram: {
        mode: env.TELEGRAM_MODE,
        configured: Boolean(env.TELEGRAM_BOT_TOKEN),
        webhookSecretSet: Boolean(env.TELEGRAM_WEBHOOK_SECRET),
      },
      payments: {
        mode: env.PAYMENTS_MODE,
        configured: env.PAYMENTS_MODE === 'mock' || isYooKassaConfigured(),
      },
      validator: { replyValidatorEnabled: env.REPLY_VALIDATOR_ENABLED },
      generatedAt: new Date().toISOString(),
    };
  });
}
