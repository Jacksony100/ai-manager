import { env, isOpenAIConfigured, llmModel } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { llmChat } from './llm';
import { redactText } from '../ingestion/redaction';

/**
 * Per-lead rolling memory. The live reply path only ever sees the last 20
 * messages (loadHistory) + the Brief; on a long conversation everything earlier
 * is lost. This keeps a compact factual recap on the Lead — who they are, what
 * they want, budget/timeline, decisions, objections, promises, current stage —
 * refreshed every LEAD_MEMORY_REFRESH_EVERY new user messages and injected into
 * the reply prompt.
 *
 * Fully opt-in (LEAD_MEMORY_ENABLED, default false). Best-effort: any failure
 * degrades to the previous summary (or none) and never breaks a reply. Facts
 * only — it never authorizes claiming to BE the owner (honesty boundary is enforced
 * downstream by replyValidator regardless).
 */

const BRIEF_FIELDS: Array<[string, string]> = [
  ['niche', 'ниша'],
  ['task', 'задача'],
  ['problem', 'проблема'],
  ['desiredResult', 'желаемый результат'],
  ['timeline', 'сроки'],
  ['budget', 'бюджет'],
  ['decisionMaker', 'ЛПР'],
  ['websiteOrSocials', 'сайт/соцсети'],
];

const STATUS_LABELS: Record<string, string> = {
  new: 'новый',
  qualifying: 'квалификация',
  brief_in_progress: 'собираем бриф',
  brief_ready: 'бриф собран',
  offer_ready: 'предложен оффер',
  payment_sent: 'отправлена ссылка на оплату',
  paid: 'оплачено',
  human_needed: 'нужен менеджер',
  human_takeover: 'ручной режим',
  rejected: 'отклонён',
  blocked: 'заблокирован',
};

export interface DeterministicLeadMemoryInput {
  brief?: Record<string, unknown> | null;
  status?: string | null;
  clientName?: string | null;
}

/** Build a factual memory line-set from the Brief + status without an LLM. Pure. */
export function buildDeterministicLeadMemory(input: DeterministicLeadMemoryInput): string {
  const lines: string[] = [];
  if (input.clientName && input.clientName.trim()) lines.push(`- клиент: ${input.clientName.trim()}`);

  const brief = input.brief ?? {};
  for (const [field, label] of BRIEF_FIELDS) {
    const value = brief[field];
    if (typeof value === 'string' && value.trim()) lines.push(`- ${label}: ${value.trim()}`);
  }

  if (input.status) {
    lines.push(`- этап: ${STATUS_LABELS[input.status] ?? input.status}`);
  }

  return lines.join('\n');
}

type HistoryRow = { role: string; text: string };

async function summarizeWithLLM(history: HistoryRow[], brief: Record<string, unknown> | null): Promise<string | null> {
  if (!isOpenAIConfigured()) return null;

  const dialogueFull = history
    .map((row) => `${row.role === 'assistant' ? 'менеджер' : 'Клиент'}: ${row.text}`)
    .join('\n');
  // Keep the NEWEST ~6000 chars (the tail): history is chronological, so
  // slicing the head would summarize the oldest turns and drop recent facts.
  const dialogue = dialogueFull.length > 6000 ? dialogueFull.slice(-6000) : dialogueFull;
  const briefText = brief
    ? Object.entries(brief)
        .filter(([, value]) => typeof value === 'string' && (value as string).trim())
        .map(([key, value]) => `${key}: ${value}`)
        .join('; ')
    : '';

  try {
    const text = (
      await llmChat({
        model: llmModel(),
        temperature: 0,
        max_tokens: 300,
        messages: [
          {
            role: 'system',
            content:
              'Сожми рабочую память по лиду в 4–6 коротких пунктов на русском: кто клиент/ниша, что нужно, ' +
              'бюджет/сроки, ключевые решения и возражения, что уже обещано, текущий этап. Только факты из диалога, ' +
              'без выдумок. НЕ включай телефоны, email, ссылки, платёжные ссылки, адреса и другие персональные данные. ' +
              'Не пиши вступлений — только пункты.',
          },
          {
            role: 'user',
            content: `Бриф: ${briefText || '—'}\n\nДиалог:\n${dialogue}`,
          },
        ],
      })
    ).trim();
    return text || null;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'lead memory LLM summarize failed');
    return null;
  }
}

function finalizeSummary(raw: string): string {
  // Defense in depth: redact any PII/secret the model might echo, then cap length.
  const redacted = redactText(raw, 'high').text.trim();
  return redacted.length > env.LEAD_MEMORY_MAX_CHARS
    ? `${redacted.slice(0, env.LEAD_MEMORY_MAX_CHARS).trimEnd()}…`
    : redacted;
}

/**
 * Return the lead's memory summary to inject, refreshing it first if enough new
 * user messages have accumulated. Returns null when disabled or unavailable.
 */
export async function maybeRefreshLeadMemory(leadId: string): Promise<string | null> {
  if (!env.LEAD_MEMORY_ENABLED) return null;

  try {
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      select: {
        status: true,
        firstName: true,
        lastName: true,
        username: true,
        memorySummary: true,
        memoryMsgCount: true,
      },
    });
    if (!lead) return null;

    const userMessageCount = await prisma.conversationMessage.count({
      where: { leadId, role: 'user' },
    });

    const stale = userMessageCount - (lead.memoryMsgCount ?? 0) >= env.LEAD_MEMORY_REFRESH_EVERY;
    const needsFirst = !lead.memorySummary && userMessageCount > 0;
    if (!stale && !needsFirst) return lead.memorySummary ?? null;

    const [brief, historyDesc] = await Promise.all([
      prisma.brief.findUnique({ where: { leadId } }),
      prisma.conversationMessage.findMany({
        where: { leadId, role: { in: ['user', 'assistant'] } },
        orderBy: { createdAt: 'desc' },
        take: 60,
        select: { role: true, text: true },
      }),
    ]);
    // Summarize the LAST 60 messages in chronological order, not the first 60.
    const history = [...historyDesc].reverse();

    const clientName =
      [lead.firstName, lead.lastName].filter(Boolean).join(' ').trim() ||
      (lead.username ? `@${lead.username}` : null);

    const llm = await summarizeWithLLM(history as HistoryRow[], brief as Record<string, unknown> | null);
    const summaryRaw =
      llm ?? buildDeterministicLeadMemory({ brief: brief as Record<string, unknown> | null, status: lead.status, clientName });
    const summary = finalizeSummary(summaryRaw);

    if (!summary) return lead.memorySummary ?? null;

    await prisma.lead.update({
      where: { id: leadId },
      data: { memorySummary: summary, memoryUpdatedAt: new Date(), memoryMsgCount: userMessageCount },
    });

    return summary;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'maybeRefreshLeadMemory failed');
    return null;
  }
}
