import type { LeadSignals } from '../signals/types';
import type { LeadProfile } from '../profile/types';
import { DialogActionPlanSchema, type DialogAction, type DialogActionPlan } from './actionPlan';
import { deriveStage, scenarioForPlan } from './stageRules';

/**
 * Dialog Orchestrator / Sales Brain (roadmap §1). Consumes the lead's cumulative
 * profile + this message's signals + the classifier intent, and returns a
 * prioritized action plan: what to acknowledge/ask/show/estimate/offer, plus a
 * humanizer pacing hint and a safety verdict. Pure & deterministic — the reply
 * generator and humanizer consume it; it never generates text or hits the DB.
 */

export interface BuildDialogActionPlanInput {
  leadId: string;
  intent: string;
  profile: LeadProfile;
  signals: LeadSignals;
  isNewLead?: boolean;
  hasBrief?: boolean;
  briefReady?: boolean;
}

export function buildDialogActionPlan(input: BuildDialogActionPlanInput): DialogActionPlan {
  const { intent, profile, signals } = input;
  const stage = deriveStage({ intent, profile, signals });
  const scenario = scenarioForPlan({ intent, stage, signals });

  const actions: DialogAction[] = [];
  const risky = signals.riskSignals.some((r) => r === 'legal' || r === 'refund' || r === 'unsafe');

  if (risky) {
    actions.push({ type: 'handoff_to_human', priority: 1, reason: `risk signals: ${signals.riskSignals.join(', ')}` });
  }
  if (intent === 'off_topic') {
    actions.push({ type: 'soft_offtopic_bridge', priority: 1, reason: 'off-topic message' });
  }
  if (input.isNewLead) {
    actions.push({ type: 'acknowledge', priority: 2, reason: 'new relevant lead' });
  }
  if (input.hasBrief || signals.buyingSignals.includes('sent_brief')) {
    actions.push({ type: 'analyze_uploaded_brief', priority: 2, reason: 'client uploaded a brief' });
  }
  if (signals.buyingSignals.includes('asks_payment') || intent === 'payment_ready') {
    actions.push({ type: 'send_payment_link', priority: 2, reason: 'client asks to pay' });
  } else if (profile.sales.readiness === 'payment_ready') {
    actions.push({ type: 'offer_payment', priority: 3, reason: 'lead is payment-ready' });
  }
  if (signals.objections.length > 0) {
    actions.push({ type: 'handle_objection', priority: 3, reason: 'objection raised', payload: { objections: signals.objections } });
  }
  const noMissing = signals.missingFields.length === 0;
  if (input.briefReady || (profile.sales.readiness === 'ready_to_start' && noMissing)) {
    actions.push({ type: 'send_estimate', priority: 3, reason: 'inputs sufficient for an estimate' });
  } else if (intent === 'price_question') {
    actions.push({ type: 'draft_estimate', priority: 4, reason: 'price intent, inputs incomplete' });
  }
  if (signals.buyingSignals.includes('asks_cases')) {
    actions.push({ type: 'show_relevant_cases', priority: 4, reason: 'client asks for cases' });
  }
  if (signals.missingFields.length > 0 && intent !== 'off_topic') {
    actions.push({
      type: 'ask_qualification_questions',
      priority: 5,
      reason: `missing: ${signals.missingFields.join(', ')}`,
      payload: { fields: signals.missingFields },
    });
  }
  // Always consider a reminder; the humanizer/sequencer gates eligibility.
  actions.push({ type: 'schedule_follow_up', priority: 9, reason: 'keep the dialog alive' });

  const plan: DialogActionPlan = {
    leadId: input.leadId,
    stage,
    intent,
    actions,
    humanizer: {
      scenario,
      shouldChunk: scenario !== 'payment' && scenario !== 'handoff',
      allowLongThinkingPause: scenario === 'complex' || scenario === 'brief_docx',
    },
    safety: {
      requiresHumanApproval: risky,
      reason: risky ? `risk signals: ${signals.riskSignals.join(', ')}` : undefined,
    },
  };

  return DialogActionPlanSchema.parse(plan);
}
