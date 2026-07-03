import { env } from '../config/env';
import { telegramClient } from '../telegram/telegramClient';

export async function notifyAdmin(text: string): Promise<boolean> {
  if (!env.ADMIN_CHAT_ID || !text.trim()) return false;
  try {
    await telegramClient.sendMessage({
      chatId: env.ADMIN_CHAT_ID,
      text,
      disableNotification: false,
    });
    return true;
  } catch (error) {
    console.warn('[adminNotifier] failed:', error instanceof Error ? error.message : error);
    return false;
  }
}

export async function notifyNewLead(input: {
  leadId: string;
  client: string;
  username?: string | null;
  message: string;
  intent: string;
}): Promise<boolean> {
  return notifyAdmin(
    [
      'Новая заявка в Telegram Business',
      `lead: ${input.leadId}`,
      `client: ${input.client}${input.username ? ` (@${input.username})` : ''}`,
      `intent: ${input.intent}`,
      '',
      input.message,
    ].join('\n'),
  );
}

export async function notifyHumanNeeded(input: {
  leadId: string;
  client: string;
  reason: string;
  message: string;
}): Promise<boolean> {
  return notifyAdmin(
    [
      'Нужен менеджер / human takeover',
      `lead: ${input.leadId}`,
      `client: ${input.client}`,
      `reason: ${input.reason}`,
      '',
      input.message,
    ].join('\n'),
  );
}

export async function notifyHumanApproval(input: {
  approvalId: string;
  leadId: string;
  client: string;
  question: string;
}): Promise<boolean> {
  return notifyAdmin(
    [
      'Нужен approval на identity-sensitive вопрос',
      `approval: ${input.approvalId}`,
      `lead: ${input.leadId}`,
      `client: ${input.client}`,
      '',
      input.question,
      '',
      `Команды: /approve ${input.approvalId} или /reject ${input.approvalId}`,
    ].join('\n'),
  );
}

export async function notifyAssistantDraft(input: {
  leadId: string;
  client: string;
  reason: string;
  question: string;
  draft: string;
}): Promise<boolean> {
  return notifyAdmin(
    [
      'Черновик ответа требует менеджера (не отправлен клиенту)',
      `lead: ${input.leadId}`,
      `client: ${input.client}`,
      `reason: ${input.reason}`,
      '',
      `Вопрос клиента: ${input.question}`,
      '',
      'Предложенный ответ:',
      input.draft,
    ].join('\n'),
  );
}

export async function notifyPaymentLinkSent(input: {
  leadId: string;
  productTitle: string;
  amountRub: number;
}): Promise<boolean> {
  return notifyAdmin(
    `Ссылка на оплату отправлена\nlead: ${input.leadId}\nproduct: ${input.productTitle}\namount: ${input.amountRub} RUB`,
  );
}

export async function notifyUrgentAlert(input: {
  alertId: string;
  leadId?: string | null;
  severity: string;
  trigger: string;
  reason: string;
  client?: string | null;
  message?: string | null;
}): Promise<boolean> {
  const lines = [
    '🚨 Срочно вмешаться',
    `severity: ${input.severity}`,
    `trigger: ${input.trigger}`,
    ...(input.leadId ? [`lead: ${input.leadId}`] : []),
    `client: ${input.client || '—'}`,
    `reason: ${input.reason}`,
  ];
  if (input.message) {
    lines.push('', 'Сообщение:', input.message.slice(0, 500));
  }
  lines.push('', 'Действия:');
  if (input.leadId) lines.push(`/takeover ${input.leadId}`);
  lines.push(`/resolve_alert ${input.alertId}`);
  return notifyAdmin(lines.join('\n'));
}

export async function notifyPaymentSucceeded(input: {
  leadId: string;
  productTitle: string;
  amountRub: number;
  yookassaPaymentId: string;
}): Promise<boolean> {
  return notifyAdmin(
    [
      'Оплата прошла',
      `lead: ${input.leadId}`,
      `payment: ${input.yookassaPaymentId}`,
      `product: ${input.productTitle}`,
      `amount: ${input.amountRub} RUB`,
    ].join('\n'),
  );
}
