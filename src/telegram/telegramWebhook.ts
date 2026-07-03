import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { notifyAdmin } from '../admin/adminNotifier';
import { handleAdminCommand } from './adminCommands';
import {
  handleBusinessConnectionUpdate,
  processBusinessMessageUpdate,
} from './telegramBusinessAdapter';
import type { TelegramUpdate } from './telegram.types';

const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export async function processTelegramUpdate(update: TelegramUpdate): Promise<void> {
  if (update.business_connection) {
    await handleBusinessConnectionUpdate(update.business_connection);
    return;
  }

  if (update.business_message) {
    await processBusinessMessageUpdate(update);
    return;
  }

  if (update.edited_business_message) {
    await prisma.botEvent.create({
      data: {
        type: 'edited_business_message',
        payload: update.edited_business_message as any,
      },
    });
    return;
  }

  if (update.deleted_business_messages) {
    await prisma.botEvent.create({
      data: {
        type: 'deleted_business_messages',
        payload: update.deleted_business_messages as any,
      },
    });
    return;
  }

  if (update.message) {
    await handleAdminCommand(update.message);
  }
}

export async function telegramWebhookRoutes(app: FastifyInstance): Promise<void> {
  app.post('/telegram/webhook', async (req: FastifyRequest, reply: FastifyReply) => {
    if (env.TELEGRAM_WEBHOOK_SECRET) {
      const provided = headerValue(req.headers[SECRET_HEADER]);
      if (provided !== env.TELEGRAM_WEBHOOK_SECRET) {
        return reply.code(401).send({ ok: false, error: 'invalid secret token' });
      }
    }

    try {
      await processTelegramUpdate(req.body as TelegramUpdate);
      return reply.code(200).send({ ok: true });
    } catch (error) {
      await notifyAdmin(
        `Ошибка Telegram webhook: ${error instanceof Error ? error.message : String(error)}`,
      ).catch(() => undefined);
      req.log.error(error, 'telegram webhook processing failed');
      return reply.code(200).send({ ok: true, processed: false });
    }
  });
}
