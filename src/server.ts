import { buildApp } from './app';
import { assertRuntimeEnv, env, isYooKassaConfigured } from './config/env';
import { ensureCatalogSeeded } from './catalog/catalogService';
import { ensurePortfolioSeeded } from './portfolio/portfolioService';
import { ensureDefaultBriefTemplate } from './agent/brief/briefTemplateService';
import { prisma } from './db/prisma';
import { startWorkers } from './queues/workers';
import { telegramClient } from './telegram/telegramClient';
import { startTelegramPolling } from './telegram/telegramPolling';

async function main(): Promise<void> {
  assertRuntimeEnv();

  // Seed the services catalog + portfolio cases on first boot (no-op when they
  // already have rows).
  await ensureCatalogSeeded();
  await ensurePortfolioSeeded();
  await ensureDefaultBriefTemplate();

  const app = buildApp();
  const worker = startWorkers();

  // Long-polling transport for networks where Telegram can't reach the webhook.
  let stopPolling: (() => void) | undefined;
  if (env.TELEGRAM_MODE === 'polling' && env.TELEGRAM_BOT_TOKEN) {
    await telegramClient
      .deleteWebhook(false)
      .catch((error: unknown) => app.log.warn(error, 'deleteWebhook before polling failed'));
    stopPolling = startTelegramPolling();
    app.log.info('telegram transport: long-polling');
  }

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  app.log.info(
    {
      delayMode: env.BOT_DELAY_MODE,
      autopilot: env.BOT_AUTOPILOT_ENABLED,
      paymentsConfigured: isYooKassaConfigured(),
      publicBaseUrl: env.PUBLIC_BASE_URL,
    },
    'ai manager started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    stopPolling?.();
    await worker.close().catch((error: unknown) => app.log.error(error, 'worker close failed'));
    await app.close().catch((error: unknown) => app.log.error(error, 'app close failed'));
    await prisma.$disconnect().catch((error: unknown) => app.log.error(error, 'prisma disconnect failed'));
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('Fatal startup error:', error);
  process.exit(1);
});
