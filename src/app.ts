import path from 'node:path';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { adminDashboardRoutes } from './admin/adminDashboardRoutes';
import { adminLoginRoutes } from './admin/adminLoginRoutes';
import { adminRoutes } from './admin/adminRoutes';
import { briefRoutes } from './admin/briefRoutes';
import { chatStatusRoutes } from './admin/chatStatusRoutes';
import { estimatesRoutes } from './admin/estimatesRoutes';
import { memoryRoutes } from './admin/memoryRoutes';
import { portfolioRoutes } from './admin/portfolioRoutes';
import { servicesRoutes } from './admin/servicesRoutes';
import { settingsRoutes } from './admin/settingsRoutes';
import { urgentRoutes } from './admin/urgentRoutes';
import { env } from './config/env';
import { adminSystemHealthRoutes, healthRoutes } from './health/healthRoutes';
import { paymentAdminRoutes } from './payments/paymentAdminRoutes';
import { yookassaWebhookRoutes } from './payments/yookassaWebhook';
import { telegramWebhookRoutes } from './telegram/telegramWebhook';

export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === 'production' ? 'info' : 'debug',
    },
    bodyLimit: 1_048_576,
    trustProxy: true,
  });

  // Memory-export uploads (Telegram JSON/HTML/zip). The file is streamed to
  // disk (not buffered), so a large export won't spike memory. Only the
  // admin-token-protected /admin/memory/* routes consume multipart bodies.
  app.register(fastifyMultipart, {
    limits: { fileSize: env.MEMORY_UPLOAD_MAX_MB * 1024 * 1024, files: 1 },
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.register(healthRoutes);
  app.register(adminSystemHealthRoutes);
  app.register(telegramWebhookRoutes);
  app.register(yookassaWebhookRoutes);
  app.register(adminLoginRoutes);
  app.register(adminRoutes);
  app.register(adminDashboardRoutes);
  app.register(memoryRoutes);
  app.register(servicesRoutes);
  app.register(settingsRoutes);
  app.register(portfolioRoutes);
  app.register(urgentRoutes);
  app.register(estimatesRoutes);
  app.register(paymentAdminRoutes);
  app.register(chatStatusRoutes);
  app.register(briefRoutes);

  // Admin dashboard static assets (HTML/CSS/JS shell only — no secrets live
  // here, the shell is a login screen that calls the bearer-token-protected
  // /admin/* API above). Safe to serve without its own auth hook, same as
  // any SPA login page.
  app.register(fastifyStatic, {
    root: path.join(__dirname, '..', 'public', 'admin'),
    prefix: '/admin-ui/',
    index: ['index.html'],
    decorateReply: true,
    // Never cache the panel shell/JS — otherwise a browser can run a stale
    // app.js against a newer index.html after a deploy and silently break login.
    cacheControl: false,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-store');
    },
  });

  return app;
}
