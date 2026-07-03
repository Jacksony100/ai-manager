import type { LeadProfile } from '../profile/types';
import type { ExtractedSignals, LeadDossier } from './brainTypes';

/**
 * Lead Dossier (spec §5). The living client card. Phase 1 builds it from the
 * persisted Lead Profile (Lead.profileJson) + the current message signals — no
 * new table. Its main job: know what is already answered so the Brain never
 * re-asks (the "против тупых повторов" rule). Pure.
 */
export function buildDossier(input: { profile: LeadProfile; signals: ExtractedSignals }): LeadDossier {
  const { profile, signals } = input;
  const objections = [...new Set([...profile.sales.objections, ...signals.objections])];

  return {
    facts: {
      niche: profile.client.niche,
      task: signals.projectFacts.task ?? profile.project.serviceType,
      serviceType: profile.project.serviceType,
      deadline: profile.project.deadline ?? signals.projectFacts.deadline,
      budget: profile.project.budget ?? signals.projectFacts.budget,
    },
    missing: signals.missingFields,
    objections,
    questionsAlreadyAsked: profile.conversation.askedQuestions,
    doNotRepeat: profile.conversation.doNotRepeat,
  };
}
