import { isFollowupAllowed, scenarioForLead, type FollowupLead, type FollowupScenario } from './followupRules';
import { FOLLOWUP_SEQUENCES } from './followupTemplates';

/**
 * Follow-up sequencer (roadmap §9). Given a lead's state and how many reminders
 * it has already received, returns the NEXT reminder (message + step + scenario)
 * or null when the lead is ineligible or the sequence is exhausted. Pure —
 * cancellation, quiet-hours deferral and the global cap are applied by the
 * humanizer/worker that calls this.
 */

export interface NextFollowup {
  scenario: FollowupScenario;
  step: number;
  text: string;
}

export interface PlanNextFollowupInput {
  lead: FollowupLead;
  /** How many reminders this lead already received (delivered), used as the step. */
  deliveredCount: number;
}

export function planNextFollowup(input: PlanNextFollowupInput): NextFollowup | null {
  if (!isFollowupAllowed(input.lead)) return null;
  const scenario = scenarioForLead(input.lead);
  if (!scenario) return null;

  const sequence = FOLLOWUP_SEQUENCES[scenario];
  const step = Math.max(0, input.deliveredCount);
  if (step >= sequence.length) return null; // sequence exhausted — go quiet
  return { scenario, step, text: sequence[step] };
}
