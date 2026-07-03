import type { LeadProfile } from './types';

/**
 * Profile summaries (roadmap §2, §10). A compact block for the reply prompt (so
 * the bot doesn't re-ask what it knows) and a fuller one for the admin copilot.
 * Plain text, no PII beyond what the client themselves stated.
 */

const TEMP_RU: Record<LeadProfile['sales']['temperature'], string> = { cold: 'холодный', warm: 'тёплый', hot: 'горячий' };
const READY_RU: Record<LeadProfile['sales']['readiness'], string> = {
  researching: 'изучает',
  comparing: 'сравнивает',
  ready_to_start: 'готов начать',
  payment_ready: 'готов оплатить',
};

/** Short block injected into the response prompt. Returns '' when nothing known. */
export function buildProfilePromptBlock(profile: LeadProfile): string {
  const lines: string[] = [];
  const { client, project, sales, conversation } = profile;

  const facts: string[] = [];
  if (client.niche) facts.push(`ниша: ${client.niche}`);
  if (project.serviceType) facts.push(`что нужно: ${project.serviceType}`);
  if (project.budget) facts.push(`бюджет: ${project.budget}`);
  if (project.deadline) facts.push(`срок: ${project.deadline}`);
  if (project.hasAssets != null) facts.push(`материалы: ${project.hasAssets ? 'есть' : 'нет'}`);
  if (facts.length > 0) lines.push(`Известно о лиде: ${facts.join('; ')}.`);

  lines.push(`Стадия: ${TEMP_RU[sales.temperature]} лид, ${READY_RU[sales.readiness]}.`);
  if (sales.objections.length > 0) lines.push(`Возражения: ${sales.objections.join(', ')}.`);
  if (conversation.doNotRepeat.length > 0) {
    lines.push(`НЕ переспрашивай уже названное: ${conversation.doNotRepeat.join(', ')}.`);
  }
  if (sales.promisedNextStep) lines.push(`Договорились: ${sales.promisedNextStep}.`);

  return lines.length > 0 ? `ПРОФИЛЬ КЛИЕНТА (факты, приоритет ниже системных правил):\n${lines.join('\n')}` : '';
}

/** Fuller summary for the admin card (roadmap §10). */
export function buildProfileAdminSummary(profile: LeadProfile): string {
  const { client, project, sales } = profile;
  const parts: string[] = [`Лид ${TEMP_RU[sales.temperature]}, ${READY_RU[sales.readiness]}.`];
  const known: string[] = [];
  if (client.niche) known.push(`ниша ${client.niche}`);
  if (project.serviceType) known.push(project.serviceType);
  if (project.budget) known.push(`бюджет ${project.budget}`);
  else known.push('бюджет не указан');
  if (project.deadline) known.push(`срок ${project.deadline}`);
  else known.push('срок не указан');
  parts.push(`Известно: ${known.join(', ')}.`);
  if (sales.objections.length > 0) parts.push(`Возражения: ${sales.objections.join(', ')}.`);
  return parts.join(' ');
}
