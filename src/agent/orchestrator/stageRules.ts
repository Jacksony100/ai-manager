import type { LeadSignals } from '../signals/types';
import type { LeadProfile } from '../profile/types';

/**
 * Stage + scenario rules (roadmap §1). Derives the funnel stage and the humanizer
 * scenario from the classifier intent, the cumulative profile and the message
 * signals. Pure. Returns DialogStage-compatible strings.
 */

export function deriveStage(input: {
  intent: string;
  profile: LeadProfile;
  signals: LeadSignals;
}): string {
  const { intent, profile, signals } = input;
  const readiness = profile.sales.readiness;

  if (signals.riskSignals.some((r) => r === 'legal' || r === 'refund' || r === 'unsafe')) return 'handoff';
  if (intent === 'off_topic') return 'greeting';
  if (intent === 'payment_ready' || readiness === 'payment_ready' || signals.buyingSignals.includes('asks_payment')) {
    return 'payment_offer';
  }
  if (signals.buyingSignals.includes('sent_receipt')) return 'receipt_review';
  if (readiness === 'ready_to_start') return 'service_recommendation';
  if (signals.missingFields.length > 0) return 'qualification';
  if (intent === 'price_question') return 'qualification';
  return 'needs_analysis';
}

export function scenarioForPlan(input: {
  intent: string;
  stage: string;
  signals: LeadSignals;
}): 'quick' | 'normal' | 'complex' | 'brief_docx' | 'payment' | 'offtopic' | 'handoff' {
  const { intent, stage, signals } = input;
  if (stage === 'handoff') return 'handoff';
  if (intent === 'off_topic') return 'offtopic';
  if (stage === 'payment_offer' || stage === 'payment_pending' || intent === 'payment_ready') return 'payment';
  if (signals.buyingSignals.includes('sent_brief')) return 'brief_docx';
  // A meaty multi-service ask reads as a complex project.
  if (signals.serviceSignals.length >= 2 || /под\s+ключ|интеграц|crm|saas|mini ?app/i.test(signals.serviceSignals.join(' '))) {
    return 'complex';
  }
  return 'normal';
}
