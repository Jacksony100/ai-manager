import {
  furtherReadiness,
  hotterTemperature,
  LeadProfileSchema,
  type LeadProfile,
  type LeadProfilePatch,
} from './types';

/**
 * Confidence merge (roadmap §2). The extractor only emits fields it is confident
 * about, so a present scalar in the patch overwrites; arrays accumulate (union,
 * deduped); sales temperature/readiness only ever escalate (never downgrade on a
 * single message) so the bot doesn't "forget" a hot lead. Pure.
 */

function uniq(...lists: Array<string[] | undefined>): string[] {
  const set = new Set<string>();
  for (const list of lists) for (const item of list ?? []) if (item.trim()) set.add(item.trim());
  return [...set];
}

function overlayScalars<T extends Record<string, unknown>>(base: T, patch: Partial<T> | undefined): T {
  const out: T = { ...base };
  if (!patch) return out;
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined && value !== null && value !== '') (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

export function mergeLeadProfile(existing: LeadProfile, patch: LeadProfilePatch): LeadProfile {
  // Project scope must ACCUMULATE, not overwrite: a later "а ещё нужен бот" must
  // not erase the earlier "интернет-магазин с CRM" (review fix). Service tags
  // union; the description keeps the fuller (longer) statement.
  const project = overlayScalars(existing.project, patch.project);
  const serviceTags = uniq(
    (existing.project.serviceType ?? '').split(','),
    (patch.project?.serviceType ?? '').split(','),
  );
  if (serviceTags.length > 0) project.serviceType = serviceTags.join(', ');
  if (existing.project.description && (project.description?.length ?? 0) < existing.project.description.length) {
    project.description = existing.project.description;
  }

  const merged: LeadProfile = {
    client: overlayScalars(existing.client, patch.client),
    project,
    sales: {
      ...existing.sales,
      ...overlayScalars(
        { promisedNextStep: existing.sales.promisedNextStep, lastOfferId: existing.sales.lastOfferId, lastPaymentId: existing.sales.lastPaymentId },
        patch.sales,
      ),
      temperature: patch.sales?.temperature
        ? hotterTemperature(existing.sales.temperature, patch.sales.temperature)
        : existing.sales.temperature,
      readiness: patch.sales?.readiness
        ? furtherReadiness(existing.sales.readiness, patch.sales.readiness)
        : existing.sales.readiness,
      objections: uniq(existing.sales.objections, patch.sales?.objections),
    },
    conversation: {
      preferredTone: patch.conversation?.preferredTone ?? existing.conversation.preferredTone,
      askedQuestions: uniq(existing.conversation.askedQuestions, patch.conversation?.askedQuestions),
      answeredQuestions: uniq(existing.conversation.answeredQuestions, patch.conversation?.answeredQuestions),
      doNotRepeat: uniq(existing.conversation.doNotRepeat, patch.conversation?.doNotRepeat),
    },
  };
  // Re-validate so the stored blob always matches the current schema shape.
  return LeadProfileSchema.parse(merged);
}
