import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { EstimateStatus, MessageRole, MessageStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { telegramClient } from '../telegram/telegramClient';
import { requireAdminToken } from './adminAuth';
import { formatEstimateLines, formatTotalRange, type DraftLine } from '../agent/estimateEngine';

/** Estimates admin API (spec §4, §12). */

const LineSchema = z.object({
  serviceId: z.string().nullable().optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(2000).nullable().optional(),
  quantity: z.coerce.number().int().min(1).max(999).default(1),
  priceFrom: z.coerce.number().int().nonnegative().default(0),
  priceTo: z.coerce.number().int().nonnegative().nullable().optional(),
  fixedPrice: z.coerce.number().int().nonnegative().nullable().optional(),
});

const EstimateBodySchema = z.object({
  leadId: z.string().nullable().optional(),
  customerName: z.string().max(200).nullable().optional(),
  customerContact: z.string().max(200).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  validUntil: z.string().datetime().nullable().optional(),
  currency: z.string().max(8).optional(),
  lines: z.array(LineSchema).max(50).default([]),
});

function computeTotals(lines: Array<z.infer<typeof LineSchema>>): { totalFrom: number; totalTo: number | null } {
  let totalFrom = 0;
  let totalTo = 0;
  let hasUpper = false;
  for (const l of lines) {
    const qty = Math.max(1, l.quantity || 1);
    const from = (l.fixedPrice ?? l.priceFrom ?? 0) * qty;
    const to = (l.fixedPrice ?? l.priceTo ?? l.priceFrom ?? 0) * qty;
    totalFrom += from;
    totalTo += to;
    if (l.priceTo != null && l.fixedPrice == null) hasUpper = true;
  }
  return { totalFrom, totalTo: hasUpper && totalTo > totalFrom ? totalTo : null };
}

function toDraftLines(lines: Array<{ title: string; quantity: number; priceFrom: number; priceTo: number | null; fixedPrice: number | null }>): DraftLine[] {
  return lines.map((l) => ({
    title: l.title,
    quantity: l.quantity,
    priceFrom: l.priceFrom,
    priceTo: l.priceTo,
    fixedPrice: l.fixedPrice,
  }));
}

export async function estimatesRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/estimates', async (req: FastifyRequest) => {
    const q = req.query as { status?: EstimateStatus; leadId?: string; take?: string };
    const take = Math.min(Number(q.take) || 50, 200);
    const estimates = await prisma.estimate.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.leadId ? { leadId: q.leadId } : {}) },
      orderBy: { createdAt: 'desc' },
      take,
      include: { lines: { orderBy: { sortOrder: 'asc' } }, lead: { select: { id: true, firstName: true, username: true } } },
    });
    return { ok: true, estimates };
  });

  app.post('/admin/estimates', async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = EstimateBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const { lines, validUntil, ...rest } = parsed.data;
    const totals = computeTotals(lines);
    const estimate = await prisma.estimate.create({
      data: {
        ...rest,
        source: 'admin',
        validUntil: validUntil ? new Date(validUntil) : null,
        totalFrom: totals.totalFrom,
        totalTo: totals.totalTo,
        lines: {
          create: lines.map((l, i) => ({
            serviceId: l.serviceId ?? null,
            title: l.title,
            description: l.description ?? null,
            quantity: l.quantity,
            priceFrom: l.priceFrom,
            priceTo: l.priceTo ?? null,
            fixedPrice: l.fixedPrice ?? null,
            sortOrder: i,
          })),
        },
      },
      include: { lines: { orderBy: { sortOrder: 'asc' } } },
    });
    return { ok: true, estimate };
  });

  app.get('/admin/estimates/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const estimate = await prisma.estimate.findUnique({
      where: { id },
      include: { lines: { orderBy: { sortOrder: 'asc' } }, lead: true },
    });
    if (!estimate) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, estimate };
  });

  app.patch('/admin/estimates/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = EstimateBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const existing = await prisma.estimate.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ ok: false, error: 'not found' });

    const { lines, validUntil, ...rest } = parsed.data;
    const data: Record<string, unknown> = { ...rest };
    if (validUntil !== undefined) data.validUntil = validUntil ? new Date(validUntil) : null;

    if (lines) {
      const totals = computeTotals(lines);
      data.totalFrom = totals.totalFrom;
      data.totalTo = totals.totalTo;
      // Replace lines wholesale (small lists).
      await prisma.estimateLine.deleteMany({ where: { estimateId: id } });
      await prisma.estimateLine.createMany({
        data: lines.map((l, i) => ({
          estimateId: id,
          serviceId: l.serviceId ?? null,
          title: l.title,
          description: l.description ?? null,
          quantity: l.quantity,
          priceFrom: l.priceFrom,
          priceTo: l.priceTo ?? null,
          fixedPrice: l.fixedPrice ?? null,
          sortOrder: i,
        })),
      });
    }

    const estimate = await prisma.estimate.update({
      where: { id },
      data,
      include: { lines: { orderBy: { sortOrder: 'asc' } } },
    });
    return { ok: true, estimate };
  });

  app.post('/admin/estimates/:id/send', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const estimate = await prisma.estimate.findUnique({
      where: { id },
      include: { lines: { orderBy: { sortOrder: 'asc' } }, lead: true },
    });
    if (!estimate) return reply.code(404).send({ ok: false, error: 'not found' });

    let delivered = false;
    if (estimate.lead?.businessConnectionId && estimate.lead.telegramChatId) {
      const lines = formatEstimateLines(toDraftLines(estimate.lines));
      const total = formatTotalRange({ totalFrom: estimate.totalFrom, totalTo: estimate.totalTo });
      const text = `По вашему описанию предварительно вижу такой состав:\n${lines}\nОриентир по бюджету: ${total}. Точную сумму зафиксируем после короткого аудита или брифа.`;
      await telegramClient
        .sendMessage({
          chatId: estimate.lead.telegramChatId,
          text,
          businessConnectionId: estimate.lead.businessConnectionId,
        })
        .then(async () => {
          delivered = true;
          await prisma.conversationMessage.create({
            data: {
              leadId: estimate.leadId!,
              role: MessageRole.assistant,
              text,
              chatId: estimate.lead!.telegramChatId,
              businessConnectionId: estimate.lead!.businessConnectionId,
              status: MessageStatus.delivered,
              deliveredAt: new Date(),
              rawJson: { estimateId: id, sentByAdminApi: true },
            },
          });
        })
        .catch(() => undefined);
    }

    const updated = await prisma.estimate.update({ where: { id }, data: { status: EstimateStatus.sent } });
    return { ok: true, estimate: updated, delivered };
  });

  app.post('/admin/estimates/:id/accept', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const estimate = await prisma.estimate.update({ where: { id }, data: { status: EstimateStatus.accepted } }).catch(() => null);
    if (!estimate) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, estimate };
  });
}
