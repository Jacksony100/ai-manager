import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { requireAdminToken } from './adminAuth';
import {
  archiveService,
  createService,
  duplicateService,
  listCategories,
  listServices,
  reorderServices,
  seedCatalog,
  updateService,
  type ServiceInput,
} from '../catalog/catalogService';

/**
 * Services / товарки admin API (spec §3, §12). Full CRUD + reorder + duplicate
 * + archive + seed, plus category listing. All /admin/* routes are bearer-token
 * protected via the shared preHandler.
 */

const ServiceBodySchema = z.object({
  title: z.string().min(1).max(200),
  slug: z.string().max(80).optional(),
  categoryId: z.string().nullable().optional(),
  shortDescription: z.string().max(2000).optional(),
  fullDescription: z.string().max(20000).nullable().optional(),
  targetNiches: z.array(z.string().max(80)).optional(),
  tags: z.array(z.string().max(80)).optional(),
  priceType: z.enum(['free', 'fixed', 'from', 'range', 'custom']).optional(),
  priceFrom: z.coerce.number().int().nonnegative().nullable().optional(),
  priceTo: z.coerce.number().int().nonnegative().nullable().optional(),
  fixedPrice: z.coerce.number().int().nonnegative().nullable().optional(),
  currency: z.string().max(8).optional(),
  isAuditFree: z.boolean().optional(),
  isActive: z.boolean().optional(),
  isFeatured: z.boolean().optional(),
  sortOrder: z.coerce.number().int().optional(),
  included: z.array(z.string().max(300)).optional(),
  notIncluded: z.array(z.string().max(300)).optional(),
  deliverables: z.array(z.string().max(300)).optional(),
  requirements: z.array(z.string().max(300)).optional(),
  timelineText: z.string().max(200).nullable().optional(),
  durationDaysFrom: z.coerce.number().int().nonnegative().nullable().optional(),
  durationDaysTo: z.coerce.number().int().nonnegative().nullable().optional(),
  briefQuestions: z.any().optional(),
  upsellServiceIds: z.array(z.string()).optional(),
  faq: z.any().optional(),
  paymentEnabled: z.boolean().optional(),
  allowYooKassa: z.boolean().optional(),
  allowBankTransfer: z.boolean().optional(),
  allowSbpTransfer: z.boolean().optional(),
});

export async function servicesRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/services', async (req: FastifyRequest) => {
    const q = req.query as Record<string, string | undefined>;
    const result = await listServices({
      q: q.q,
      categoryId: q.categoryId,
      status: (q.status as any) || 'active',
      priceType: q.priceType,
      auditFree: q.auditFree === undefined ? undefined : q.auditFree === 'true',
      payableOnline: q.payableOnline === undefined ? undefined : q.payableOnline === 'true',
      niche: q.niche,
      take: q.take ? Number(q.take) : undefined,
      skip: q.skip ? Number(q.skip) : undefined,
    });
    return { ok: true, ...result };
  });

  app.get('/admin/services/categories', async () => {
    const categories = await listCategories();
    return { ok: true, categories };
  });

  app.post('/admin/services/categories', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = z
      .object({ slug: z.string().min(1).max(60), title: z.string().min(1).max(120), emoji: z.string().max(8).optional(), sortOrder: z.coerce.number().int().optional() })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const category = await prisma.serviceCategory.upsert({
      where: { slug: parsed.data.slug },
      create: parsed.data,
      update: { title: parsed.data.title, emoji: parsed.data.emoji, sortOrder: parsed.data.sortOrder },
    });
    return { ok: true, category };
  });

  app.post('/admin/services/seed', async () => {
    const result = await seedCatalog();
    return { ok: true, ...result };
  });

  app.patch('/admin/services/reorder', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = z
      .object({ order: z.array(z.object({ id: z.string(), sortOrder: z.coerce.number().int() })).max(1000) })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    await reorderServices(parsed.data.order);
    return { ok: true };
  });

  app.post('/admin/services', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = ServiceBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const service = await createService(parsed.data as ServiceInput);
    return { ok: true, service };
  });

  app.get('/admin/services/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const service = await prisma.serviceProduct.findUnique({ where: { id }, include: { category: true } });
    if (!service) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, service };
  });

  app.patch('/admin/services/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = ServiceBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const service = await updateService(id, parsed.data as any);
    if (!service) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, service };
  });

  app.delete('/admin/services/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const done = await archiveService(id);
    if (!done) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, archived: true };
  });

  app.post('/admin/services/:id/duplicate', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const service = await duplicateService(id);
    if (!service) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, service };
  });
}
