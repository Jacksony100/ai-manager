import { HumanApprovalStatus, LeadStatus, MessageRole } from '@prisma/client';
import { env } from '../config/env';
import { prisma as defaultPrisma } from '../db/prisma';
import { telegramClient as defaultTelegramClient } from './telegramClient';
import type { TelegramMessage } from './telegram.types';

interface AdminCommandDeps {
  prisma?: any;
  telegramClient?: Pick<typeof defaultTelegramClient, 'sendMessage'>;
}

function adminChatMatches(message: TelegramMessage): boolean {
  return Boolean(env.ADMIN_CHAT_ID && String(message.chat.id) === env.ADMIN_CHAT_ID);
}

function leadTitle(lead: any): string {
  const name = [lead.firstName, lead.lastName].filter(Boolean).join(' ') || 'без имени';
  const username = lead.username ? `@${lead.username}` : 'без username';
  return `${lead.id} | ${name} | ${username} | ${lead.status}`;
}

async function replyAdmin(
  chatId: string | number,
  text: string,
  deps: Required<Pick<AdminCommandDeps, 'telegramClient'>>,
): Promise<void> {
  await deps.telegramClient.sendMessage({ chatId, text, disableNotification: true });
}

async function sendToLead(
  lead: any,
  text: string,
  deps: Required<Pick<AdminCommandDeps, 'telegramClient'>> & Required<Pick<AdminCommandDeps, 'prisma'>>,
): Promise<void> {
  if (!lead.businessConnectionId) {
    throw new Error('Lead has no businessConnectionId');
  }
  await deps.telegramClient.sendMessage({
    chatId: lead.telegramChatId,
    text,
    businessConnectionId: lead.businessConnectionId,
  });
  await deps.prisma.conversationMessage.create({
    data: {
      leadId: lead.id,
      role: MessageRole.assistant,
      text,
      chatId: lead.telegramChatId,
      businessConnectionId: lead.businessConnectionId,
      rawJson: { sentByAdmin: true },
    },
  });
}

export async function handleAdminCommand(
  message: TelegramMessage,
  deps: AdminCommandDeps = {},
): Promise<boolean> {
  if (!adminChatMatches(message)) return false;

  const prisma = deps.prisma ?? defaultPrisma;
  const telegramClient = deps.telegramClient ?? defaultTelegramClient;
  const text = (message.text ?? '').trim();
  if (!text.startsWith('/')) return true;

  const [command, ...rest] = text.split(/\s+/);
  const arg = rest[0];
  const adminChatId = message.chat.id;

  try {
    if (command === '/leads') {
      const leads = await prisma.lead.findMany({
        orderBy: { updatedAt: 'desc' },
        take: 20,
      });
      await replyAdmin(
        adminChatId,
        leads.length ? leads.map(leadTitle).join('\n') : 'Лидов пока нет.',
        { telegramClient },
      );
      return true;
    }

    if (command === '/lead' && arg) {
      const lead = await prisma.lead.findUnique({
        where: { id: arg },
        include: { brief: true, payments: true, messages: { orderBy: { createdAt: 'asc' } } },
      });
      await replyAdmin(
        adminChatId,
        lead ? JSON.stringify(lead, null, 2).slice(0, 3900) : 'Лид не найден.',
        { telegramClient },
      );
      return true;
    }

    if (command === '/takeover' && arg) {
      await prisma.lead.update({ where: { id: arg }, data: { status: LeadStatus.human_takeover } });
      await replyAdmin(adminChatId, `Human takeover включён для ${arg}.`, { telegramClient });
      return true;
    }

    if (command === '/release' && arg) {
      await prisma.lead.update({ where: { id: arg }, data: { status: LeadStatus.qualifying } });
      await replyAdmin(adminChatId, `Автопилот снова включён для ${arg}.`, { telegramClient });
      return true;
    }

    if (command === '/block' && arg) {
      await prisma.lead.update({ where: { id: arg }, data: { status: LeadStatus.blocked } });
      await replyAdmin(adminChatId, `Лид ${arg} заблокирован.`, { telegramClient });
      return true;
    }

    if (command === '/send' && arg) {
      const clientText = text.replace(/^\/send\s+\S+\s*/i, '').trim();
      if (!clientText) {
        await replyAdmin(adminChatId, 'Формат: /send {leadId} текст', { telegramClient });
        return true;
      }
      const lead = await prisma.lead.findUnique({ where: { id: arg } });
      if (!lead) {
        await replyAdmin(adminChatId, 'Лид не найден.', { telegramClient });
        return true;
      }
      await sendToLead(lead, clientText, { prisma, telegramClient });
      await replyAdmin(adminChatId, `Отправлено через business_connection_id лидa ${arg}.`, {
        telegramClient,
      });
      return true;
    }

    if ((command === '/approve' || command === '/reject') && arg) {
      const approval = await prisma.humanApproval.findUnique({
        where: { id: arg },
        include: { lead: true },
      });
      if (!approval) {
        await replyAdmin(adminChatId, 'Approval не найден.', { telegramClient });
        return true;
      }
      const status =
        command === '/approve' ? HumanApprovalStatus.approved : HumanApprovalStatus.rejected;
      await prisma.humanApproval.update({
        where: { id: arg },
        data: { status, resolvedAt: new Date() },
      });
      if (status === HumanApprovalStatus.approved && approval.proposedResponse) {
        await sendToLead(approval.lead, approval.proposedResponse, { prisma, telegramClient });
      }
      await replyAdmin(adminChatId, `${command === '/approve' ? 'Approved' : 'Rejected'} ${arg}.`, {
        telegramClient,
      });
      return true;
    }

    await replyAdmin(
      adminChatId,
      [
        'Команды:',
        '/leads',
        '/lead {id}',
        '/takeover {id}',
        '/release {id}',
        '/approve {approvalId}',
        '/reject {approvalId}',
        '/block {id}',
        '/send {id} текст',
      ].join('\n'),
      { telegramClient },
    );
    return true;
  } catch (error) {
    await replyAdmin(
      adminChatId,
      `Ошибка команды: ${error instanceof Error ? error.message : String(error)}`,
      { telegramClient },
    );
    return true;
  }
}
