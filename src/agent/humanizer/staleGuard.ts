import { prisma as defaultPrisma } from '../../db/prisma';
import { isProtectedPurpose, type OutboundPurpose } from './types';

/**
 * Stale guard between chunks (spec §17). The existing worker guards check once
 * before sending; humanized delivery streams over several seconds, so we re-check
 * before EVERY chunk. Aborts when the client wrote a newer message, a human took
 * over, or the lead was blocked. Protected purposes (payment link, already-parsed
 * brief analysis) never abort — a new client message spawns an extra reply
 * instead of losing them.
 */

export interface StaleGuardInput {
  leadId: string;
  chatId: string;
  businessConnectionId: string;
  generatedAt: string;
  kind: 'fixed' | 'generate' | 'payment';
  purpose?: OutboundPurpose;
  currentJobId?: string;
}

export interface StaleGuardDeps {
  prisma?: typeof defaultPrisma;
  /** Extra check (e.g. isJobSuperseded) wired by the worker. */
  isSuperseded?: () => Promise<boolean>;
}

export async function shouldAbortHumanizedSend(
  input: StaleGuardInput,
  deps: StaleGuardDeps = {},
): Promise<boolean> {
  if (input.kind === 'payment') return false;
  if (isProtectedPurpose(input.purpose)) return false;

  const prisma = deps.prisma ?? defaultPrisma;

  const lead = await prisma.lead
    .findUnique({ where: { id: input.leadId }, select: { status: true } })
    .catch(() => null);
  if (!lead) return true;
  if (lead.status === 'human_takeover' || lead.status === 'blocked') return true;

  const newerClientMessage = await prisma.conversationMessage
    .findFirst({
      where: { leadId: input.leadId, role: 'user', createdAt: { gt: new Date(input.generatedAt) } },
      select: { id: true },
    })
    .catch(() => null);
  if (newerClientMessage) return true;

  if (deps.isSuperseded && (await deps.isSuperseded())) return true;
  return false;
}
