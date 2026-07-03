import type { LeadProfile } from '../profile/types';

/**
 * Brain Context Builder (spec §3). Assembles the full deal context the Brain
 * needs into one object. Phase 1 is a PURE assembler over what the worker already
 * loaded (lead, history, brief, profile) — no extra DB round-trips, deterministic:
 * a missing field is empty, never invented.
 */
export interface BrainContext {
  leadId: string;
  status: string;
  stage: string;
  username?: string | null;
  latestText: string;
  history: Array<{ role: string; text: string }>;
  briefExists: boolean;
  briefMissing: string[];
  profile: LeadProfile;
}

export function buildBrainContext(input: {
  leadId: string;
  status: string;
  stage: string;
  username?: string | null;
  latestText: string;
  history: Array<{ role: string; text: string }>;
  briefExists: boolean;
  briefMissing: string[];
  profile: LeadProfile;
}): BrainContext {
  return {
    leadId: input.leadId,
    status: input.status,
    stage: input.stage,
    username: input.username,
    latestText: input.latestText,
    history: input.history.slice(-12),
    briefExists: input.briefExists,
    briefMissing: input.briefMissing,
    profile: input.profile,
  };
}
