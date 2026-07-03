import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { requireAdminToken } from './adminAuth';
import { getPortfolioSettings, savePortfolioSettings } from '../settings/settingsService';
import { getTemplateBody } from '../settings/templates';
import {
  archivePortfolioCase,
  buildPortfolioReply,
  createPortfolioCase,
  deriveServiceTags,
  duplicatePortfolioCase,
  listPortfolioCases,
  seedPortfolioCases,
  selectRelevantCases,
  updatePortfolioCase,
  type PortfolioCaseInput,
} from '../portfolio/portfolioService';

/**
 * Portfolio / cases admin API (spec §9). CRUD + seed + sync + a preview endpoint
 * that shows exactly which cases the AI would pick and the reply it would send.
 * Bearer-token protected via the shared preHandler.
 */

const CaseBodySchema = z.object({
  title: z.string().min(1).max(200),
  slug: z.string().max(80).optional(),
  subtitle: z.string().max(400).nullable().optional(),
  description: z.string().min(1).max(4000),
  status: z.enum(['public', 'demo', 'soon', 'private', 'nda', 'open_source']).optional(),
  sourceUrl: z.string().max(500).nullable().optional(),
  projectUrl: z.string().max(500).nullable().optional(),
  imageUrl: z.string().max(500).nullable().optional(),
  categories: z.array(z.string().max(60)).optional(),
  tags: z.array(z.string().max(60)).optional(),
  targetNiches: z.array(z.string().max(60)).optional(),
  services: z.array(z.string().max(40)).optional(),
  techStack: z.array(z.string().max(60)).optional(),
  whatDone: z.array(z.string().max(300)).optional(),
  businessValue: z.string().max(2000).nullable().optional(),
  safeToMention: z.boolean().optional(),
  sortOrder: z.coerce.number().int().optional(),
  isFeatured: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

const PortfolioSettingsBodySchema = z.object({
  portfolioEnabled: z.boolean().optional(),
  portfolioSourceUrl: z.string().max(500).optional(),
  portfolioReplyMode: z.enum(['link_only', 'summary_and_link', 'relevant_cases_and_link']).optional(),
  portfolioAutoMentionEnabled: z.boolean().optional(),
  portfolioAskNicheBeforeCases: z.boolean().optional(),
  portfolioMaxCasesInReply: z.coerce.number().int().min(1).max(5).optional(),
  portfolioIncludeTechStack: z.boolean().optional(),
  portfolioIncludePrivateCases: z.boolean().optional(),
  portfolioCtaAfterCases: z.boolean().optional(),
  portfolioAutoSyncEnabled: z.boolean().optional(),
});

export async function portfolioRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  // --- Settings ---
  app.get('/admin/portfolio/settings', async () => {
    return { ok: true, settings: await getPortfolioSettings() };
  });

  app.patch('/admin/portfolio/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = PortfolioSettingsBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const settings = await savePortfolioSettings(parsed.data);
    return { ok: true, settings };
  });

  // --- Cases CRUD ---
  app.get('/admin/portfolio/cases', async (req: FastifyRequest) => {
    const q = req.query as Record<string, string | undefined>;
    const result = await listPortfolioCases({
      q: q.q,
      status: q.status,
      service: q.service,
      category: q.category,
      take: q.take ? Number(q.take) : undefined,
      skip: q.skip ? Number(q.skip) : undefined,
    });
    return { ok: true, ...result };
  });

  app.post('/admin/portfolio/seed', async () => {
    const result = await seedPortfolioCases();
    await savePortfolioSettings({ portfolioLastSyncedAt: new Date().toISOString() });
    return { ok: true, ...result };
  });

  // "Заполнить с сайта" — re-import the bundled example.com cases and stamp
  // the sync time. (Deliberately not a per-request live fetch, spec §2.)
  app.post('/admin/portfolio/sync', async () => {
    const result = await seedPortfolioCases();
    const settings = await savePortfolioSettings({ portfolioLastSyncedAt: new Date().toISOString() });
    return { ok: true, ...result, settings };
  });

  // Preview: client text → which cases the AI picks + the reply it would send.
  app.post('/admin/portfolio/preview', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = z.object({ text: z.string().min(1).max(2000) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const settings = await getPortfolioSettings();
    const tags = deriveServiceTags(parsed.data.text);
    const nicheKnown = tags.length > 0;
    const allActive = await prisma.portfolioCase.findMany({
      where: { isActive: true },
      orderBy: [{ isFeatured: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const shouldPickCases =
      settings.portfolioEnabled &&
      settings.portfolioReplyMode === 'relevant_cases_and_link' &&
      (!settings.portfolioAskNicheBeforeCases || nicheKnown);
    const cases = shouldPickCases
      ? selectRelevantCases(allActive, {
          text: parsed.data.text,
          serviceTags: tags,
          limit: settings.portfolioMaxCasesInReply,
          includePrivate: settings.portfolioIncludePrivateCases,
        })
      : [];
    // Mirror the runtime exactly: enabled → buildPortfolioReply; disabled →
    // the neutral `portfolio_link` template (same as inboundHandler sends).
    const answer = settings.portfolioEnabled
      ? buildPortfolioReply({ settings, cases, nicheKnown })
      : await getTemplateBody('portfolio_link', { portfolio_url: settings.portfolioSourceUrl });
    return {
      ok: true,
      tags,
      cases: cases.map((c) => ({ slug: c.slug, title: c.title, status: c.status })),
      reply: answer,
    };
  });

  app.get('/admin/portfolio/cases/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const item = await prisma.portfolioCase.findUnique({ where: { id } });
    if (!item) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, case: item };
  });

  app.post('/admin/portfolio/cases', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = CaseBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const item = await createPortfolioCase(parsed.data as PortfolioCaseInput);
    return { ok: true, case: item };
  });

  app.patch('/admin/portfolio/cases/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = CaseBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const item = await updatePortfolioCase(id, parsed.data as any);
    if (!item) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, case: item };
  });

  app.delete('/admin/portfolio/cases/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const done = await archivePortfolioCase(id);
    if (!done) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, archived: true };
  });

  app.post('/admin/portfolio/cases/:id/duplicate', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const item = await duplicatePortfolioCase(id);
    if (!item) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, case: item };
  });
}
