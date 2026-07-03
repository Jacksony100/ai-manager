import { prisma as defaultPrisma } from '../../db/prisma';
import type { LeadSignals } from '../signals/types';
import { extractProfilePatch } from './profileExtractor';
import { mergeLeadProfile } from './profileMerge';
import { emptyLeadProfile, LeadProfileSchema, type LeadProfile } from './types';

/**
 * Lead Profile service (roadmap §2). Loads the cumulative profile from
 * Lead.profileJson, applies a confident-only patch from the latest message, and
 * persists the merged result. Injectable prisma for tests. Never throws on a
 * malformed stored blob — it falls back to an empty profile.
 */

export interface LeadProfileDeps {
  prisma?: typeof defaultPrisma;
}

export async function loadLeadProfile(leadId: string, deps: LeadProfileDeps = {}): Promise<LeadProfile> {
  const prisma = deps.prisma ?? defaultPrisma;
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { profileJson: true } }).catch(() => null);
  const parsed = LeadProfileSchema.safeParse(lead?.profileJson ?? {});
  return parsed.success ? parsed.data : emptyLeadProfile();
}

export interface UpdateLeadProfileInput {
  leadId: string;
  text: string;
  signals: LeadSignals;
  intent: string;
}

export async function updateLeadProfile(input: UpdateLeadProfileInput, deps: LeadProfileDeps = {}): Promise<LeadProfile> {
  const prisma = deps.prisma ?? defaultPrisma;
  const existing = await loadLeadProfile(input.leadId, deps);
  const patch = extractProfilePatch({ text: input.text, signals: input.signals, intent: input.intent });
  const merged = mergeLeadProfile(existing, patch);

  await prisma.lead
    .update({ where: { id: input.leadId }, data: { profileJson: merged as any } })
    .catch(() => undefined);

  // Telemetry: which sections changed (keys only — no PII / message text).
  const changed = Object.keys(patch);
  if (changed.length > 0) {
    await prisma.botEvent
      .create({ data: { leadId: input.leadId, type: 'lead_profile_updated', payload: { changed } as any } })
      .catch(() => undefined);
  }

  return merged;
}
