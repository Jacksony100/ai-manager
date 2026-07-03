import { HumanApprovalStatus, LeadStatus, MessageRole, MessageStatus, Prisma } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { telegramClient } from '../telegram/telegramClient';
import { requireAdminToken } from './adminAuth';

const SendBodySchema = z.object({ text: z.string().min(1).max(3500) });

export interface ApprovalActionDeps {
  prisma?: any;
  /** Sends the approved draft to the client (defaults to sendLeadMessage). */
  send?: (leadId: string, text: string) => Promise<unknown>;
}

export type ApprovalActionResult =
  | { ok: true; alreadyProcessed?: boolean }
  | { ok: false; notFound: true };

/**
 * Approve a pending approval and send the draft to the client. Atomic: the
 * `updateMany` with `status: pending` in the WHERE clause is the claim — of two
 * concurrent approves (double-click, retry, two admin tabs) exactly one
 * observes count=1 and sends; the other returns alreadyProcessed.
 */
export async function approveApproval(
  id: string,
  deps: ApprovalActionDeps = {},
): Promise<ApprovalActionResult> {
  const db = deps.prisma ?? prisma;
  const send = deps.send ?? sendLeadMessage;

  const claimed = await db.humanApproval.updateMany({
    where: { id, status: HumanApprovalStatus.pending },
    data: { status: HumanApprovalStatus.approved, resolvedAt: new Date() },
  });
  if (claimed.count !== 1) {
    const exists = await db.humanApproval.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return { ok: false, notFound: true };
    return { ok: true, alreadyProcessed: true };
  }

  const approval = await db.humanApproval.findUnique({ where: { id } });
  if (approval?.proposedResponse) {
    await send(approval.leadId, approval.proposedResponse);
  }
  return { ok: true };
}

/** Reject a pending approval. Same conditional-update pattern as approve. */
export async function rejectApproval(
  id: string,
  deps: ApprovalActionDeps = {},
): Promise<ApprovalActionResult> {
  const db = deps.prisma ?? prisma;
  const claimed = await db.humanApproval.updateMany({
    where: { id, status: HumanApprovalStatus.pending },
    data: { status: HumanApprovalStatus.rejected, resolvedAt: new Date() },
  });
  if (claimed.count !== 1) {
    const exists = await db.humanApproval.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return { ok: false, notFound: true };
    return { ok: true, alreadyProcessed: true };
  }
  return { ok: true };
}

async function sendLeadMessage(leadId: string, text: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) return null;
  if (!lead.businessConnectionId) {
    throw new Error('Lead has no business_connection_id');
  }

  await telegramClient.sendMessage({
    chatId: lead.telegramChatId,
    text,
    businessConnectionId: lead.businessConnectionId,
  });
  await prisma.conversationMessage.create({
    data: {
      leadId,
      role: MessageRole.assistant,
      text,
      chatId: lead.telegramChatId,
      businessConnectionId: lead.businessConnectionId,
      // "Two checks" (spec §14): admin-sent outbound is delivered on success.
      status: MessageStatus.delivered,
      deliveredAt: new Date(),
      rawJson: { sentByAdminApi: true },
    },
  });
  return lead;
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  app.get('/admin/leads', async (req: FastifyRequest) => {
    const query = req.query as { status?: LeadStatus; take?: string; q?: string };
    const take = Math.min(Number(query.take) || 50, 200);
    const search = query.q?.trim();

    const where: Prisma.LeadWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { username: { contains: search, mode: 'insensitive' } },
              { firstName: { contains: search, mode: 'insensitive' } },
              { lastName: { contains: search, mode: 'insensitive' } },
              { telegramChatId: { contains: search } },
            ],
          }
        : {}),
    };

    const leads = await prisma.lead.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take,
      include: {
        brief: true,
        _count: { select: { messages: true, payments: true, approvals: true } },
      },
    });
    return { ok: true, leads };
  });

  app.get('/admin/leads/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const lead = await prisma.lead.findUnique({
      where: { id },
      include: {
        brief: true,
        offers: { orderBy: { createdAt: 'desc' } },
        payments: { orderBy: { createdAt: 'desc' } },
        approvals: { orderBy: { createdAt: 'desc' } },
        urgentAlerts: {
          where: { status: { in: ['open', 'acknowledged'] } },
          orderBy: { createdAt: 'desc' },
        },
        messages: { orderBy: { createdAt: 'asc' }, take: 200 },
      },
    });
    if (!lead) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, lead };
  });

  app.post('/admin/leads/:id/takeover', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const lead = await prisma.lead.update({
      where: { id },
      data: { status: LeadStatus.human_takeover },
    }).catch(() => null);
    if (!lead) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, lead };
  });

  app.post('/admin/leads/:id/release', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const lead = await prisma.lead.update({
      where: { id },
      data: { status: LeadStatus.qualifying },
    }).catch(() => null);
    if (!lead) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, lead };
  });

  // REST parity with the existing Telegram admin `/block` command.
  app.post('/admin/leads/:id/block', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const lead = await prisma.lead.update({
      where: { id },
      data: { status: LeadStatus.blocked },
    }).catch(() => null);
    if (!lead) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, lead };
  });

  app.post('/admin/leads/:id/send', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = SendBodySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const lead = await sendLeadMessage(id, parsed.data.text);
    if (!lead) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true };
  });

  app.post('/admin/approvals/:id/approve', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const result = await approveApproval(id);
    if (!result.ok) return reply.code(404).send({ ok: false, error: 'not found' });
    return result;
  });

  app.post('/admin/approvals/:id/reject', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const result = await rejectApproval(id);
    if (!result.ok) return reply.code(404).send({ ok: false, error: 'not found' });
    return result;
  });
}
