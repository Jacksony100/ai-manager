import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MessageStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { telegramClient } from '../telegram/telegramClient';
import { requireAdminToken } from './adminAuth';

/**
 * Message read/delivery status API (spec §10). Internal seen-markers power the
 * "two checks" UX inside the panel/widget; external channels (Telegram) get a
 * best-effort readBusinessMessage when the admin opens a dialog.
 */
export async function chatStatusRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdminToken);

  // Mark a conversation read by the admin or the client (spec §10).
  app.post('/chat/conversations/:id/read', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = z.object({ by: z.enum(['admin', 'client']).default('admin') }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const lead = await prisma.lead.findUnique({ where: { id } });
    if (!lead) return reply.code(404).send({ ok: false, error: 'not found' });

    const now = new Date();
    if (parsed.data.by === 'client') {
      // The client read our messages → mark outbound rows as read.
      await prisma.lead.update({ where: { id }, data: { clientReadAt: now } });
      await prisma.conversationMessage.updateMany({
        where: { leadId: id, role: { in: ['assistant', 'admin'] }, readAt: null },
        data: { status: MessageStatus.read, readAt: now },
      });
    } else {
      // The admin opened the dialog → mark the latest inbound message read on
      // Telegram (best-effort; gives the client "read" in their own client).
      await prisma.lead.update({ where: { id }, data: { adminReadAt: now } });
      const lastInbound = await prisma.conversationMessage.findFirst({
        where: { leadId: id, role: 'user', telegramMessageId: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { telegramMessageId: true, chatId: true, businessConnectionId: true },
      });
      if (lastInbound?.telegramMessageId && lastInbound.businessConnectionId && lastInbound.chatId) {
        await telegramClient
          .readBusinessMessage({
            businessConnectionId: lastInbound.businessConnectionId,
            chatId: Number(lastInbound.chatId),
            messageId: lastInbound.telegramMessageId,
          })
          .catch(() => undefined);
      }
    }
    return { ok: true };
  });

  // Update a single message's delivery status (spec §10).
  app.patch('/chat/messages/:id/status', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({ status: z.enum(['sending', 'sent', 'delivered', 'read', 'failed']) })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    const now = new Date();
    const data: Record<string, unknown> = { status: parsed.data.status as MessageStatus };
    if (parsed.data.status === 'delivered') data.deliveredAt = now;
    if (parsed.data.status === 'read') data.readAt = now;
    const message = await prisma.conversationMessage.update({ where: { id }, data }).catch(() => null);
    if (!message) return reply.code(404).send({ ok: false, error: 'not found' });
    return { ok: true, message };
  });
}
