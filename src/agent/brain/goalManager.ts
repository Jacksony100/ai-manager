import type { BrainGoal, ExtractedSignals, LeadDossier, LeadScore } from './brainTypes';

/**
 * Goal Manager (spec §8). Every reply has ONE primary goal that moves the deal —
 * not "answer the question" but "advance the sale". Priority-ordered rules over
 * the Next-Best-Action matrix. Pure.
 */
export function chooseGoal(input: {
  stage: string;
  signals: ExtractedSignals;
  dossier: LeadDossier;
  score: LeadScore;
}): BrainGoal {
  const { signals: s, dossier, score } = input;

  // 1. Safety / handoff first.
  if (s.riskFlags.includes('asks_for_human') || s.riskFlags.includes('legal_or_guarantee') || score.segment === 'risky') {
    return 'schedule_call_or_handoff';
  }
  // 2. Money moments.
  if (s.intents.includes('receipt_upload')) return 'review_receipt';
  if (s.intents.includes('payment_ready') || s.buyerSignals.readiness === 'ready_to_pay') {
    return dossier.facts.budget || dossier.facts.serviceType ? 'offer_payment_method' : 'give_price_range';
  }
  // 3. Brief.
  if (s.intents.includes('brief_upload')) return 'analyze_brief';
  // 4. Objection.
  if (s.objections.length > 0) return 'handle_objection';
  // 5. Off-topic bridge.
  if (s.intents.includes('offtopic') || s.intents.includes('off_topic')) return 'smalltalk_bridge_back';
  // 6. Proof.
  if (s.intents.includes('portfolio_question')) return 'show_relevant_case';
  // 7. Price / estimate.
  if (s.intents.includes('price_question')) {
    return dossier.missing.length === 0 ? 'prepare_estimate' : 'give_price_range';
  }
  if (dossier.missing.length === 0 && s.serviceHints.length > 0) return 'prepare_estimate';
  // 8. Qualify.
  if (dossier.missing.length > 0) return 'collect_key_fact';
  if (s.serviceHints.length > 0) return 'recommend_service';
  return 'acknowledge_and_clarify';
}
