import { z } from 'zod';

/**
 * Lead Profile / Client Dossier (roadmap §2). A cumulative memory of the client
 * that outlives a single message: who they are, project facts, sales state and
 * conversation memory (what was asked/answered, what NOT to re-ask). Stored on
 * Lead.profileJson, confidence-merged so weak guesses never overwrite firm data.
 */

export const LeadProfileSchema = z.object({
  client: z
    .object({
      name: z.string().optional(),
      role: z.string().optional(),
      company: z.string().optional(),
      niche: z.string().optional(),
      city: z.string().optional(),
      source: z.string().optional(),
    })
    .default({}),
  project: z
    .object({
      serviceType: z.string().optional(),
      description: z.string().optional(),
      currentState: z.string().optional(),
      desiredOutcome: z.string().optional(),
      deadline: z.string().optional(),
      budget: z.string().optional(),
      hasAssets: z.boolean().optional(),
      hasReferences: z.boolean().optional(),
    })
    .default({}),
  sales: z
    .object({
      temperature: z.enum(['cold', 'warm', 'hot']).default('cold'),
      readiness: z.enum(['researching', 'comparing', 'ready_to_start', 'payment_ready']).default('researching'),
      objections: z.array(z.string()).default([]),
      promisedNextStep: z.string().optional(),
      lastOfferId: z.string().optional(),
      lastPaymentId: z.string().optional(),
    })
    .default({}),
  conversation: z
    .object({
      preferredTone: z.enum(['short', 'detailed', 'friendly', 'business']).optional(),
      askedQuestions: z.array(z.string()).default([]),
      answeredQuestions: z.array(z.string()).default([]),
      doNotRepeat: z.array(z.string()).default([]),
    })
    .default({}),
});

export type LeadProfile = z.infer<typeof LeadProfileSchema>;

/** A partial patch emitted by the extractor (only confident fields present). */
export type LeadProfilePatch = {
  client?: Partial<LeadProfile['client']>;
  project?: Partial<LeadProfile['project']>;
  sales?: Partial<Omit<LeadProfile['sales'], 'objections'>> & { objections?: string[] };
  conversation?: Partial<{
    preferredTone: LeadProfile['conversation']['preferredTone'];
    askedQuestions: string[];
    answeredQuestions: string[];
    doNotRepeat: string[];
  }>;
};

export function emptyLeadProfile(): LeadProfile {
  return LeadProfileSchema.parse({});
}

const TEMP_RANK: Record<LeadProfile['sales']['temperature'], number> = { cold: 0, warm: 1, hot: 2 };
const READINESS_RANK: Record<LeadProfile['sales']['readiness'], number> = {
  researching: 0,
  comparing: 1,
  ready_to_start: 2,
  payment_ready: 3,
};

export function hotterTemperature(
  a: LeadProfile['sales']['temperature'],
  b: LeadProfile['sales']['temperature'],
): LeadProfile['sales']['temperature'] {
  return TEMP_RANK[a] >= TEMP_RANK[b] ? a : b;
}

export function furtherReadiness(
  a: LeadProfile['sales']['readiness'],
  b: LeadProfile['sales']['readiness'],
): LeadProfile['sales']['readiness'] {
  return READINESS_RANK[a] >= READINESS_RANK[b] ? a : b;
}
