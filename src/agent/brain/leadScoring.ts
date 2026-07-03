import { env } from '../../config/env';
import type { ExtractedSignals, LeadDossier, LeadScore } from './brainTypes';

/**
 * Lead Scoring Engine (spec §7). Turns signals + dossier into readiness/urgency/
 * fit/value/risk (0-100) and a segment, so the Brain knows who is hot, who needs
 * a human, and who can run on autopilot. Deterministic formula, pure.
 */

const clamp = (n: number): number => Math.max(0, Math.min(100, Math.round(n)));

export function scoreLead(input: { signals: ExtractedSignals; dossier: LeadDossier }): LeadScore {
  const { signals: s, dossier } = input;
  const reasons: string[] = [];

  let readiness = 30;
  if (s.intents.includes('price_question')) {
    readiness += 20;
    reasons.push('asked price');
  }
  if (s.intents.includes('payment_ready') || s.buyerSignals.readiness === 'ready_to_pay') {
    readiness += 30;
    reasons.push('payment-ready');
  } else if (s.buyerSignals.readiness === 'hot') {
    readiness += 20;
    reasons.push('ready to start');
  }
  if (s.intents.includes('brief_upload')) readiness += 15;
  if (s.projectFacts.deadline) readiness += 10;
  if (s.objections.includes('thinking')) readiness -= 15;
  if (s.objections.includes('expensive')) readiness -= 20;
  // A payment-ready buyer is at the top of the funnel regardless of how terse
  // the message was ("куда оплатить?").
  if (s.buyerSignals.readiness === 'ready_to_pay') readiness = Math.max(readiness, 85);

  let urgency = 20;
  if (s.buyerSignals.urgency === 'high' || s.buyerSignals.urgency === 'critical') {
    urgency += 30;
    reasons.push('urgent deadline');
  }
  if (s.projectFacts.deadline) urgency += 15;

  let fit = 40;
  if (s.serviceHints.length > 0) fit += 20;
  if (s.projectFacts.budget || dossier.facts.niche || s.projectFacts.task) fit += 15;
  if (s.intents.includes('offtopic') || (s.serviceHints.length === 0 && !s.intents.includes('project_request'))) fit -= 30;

  let value = 40;
  if (s.buyerSignals.complexity === 'complex') value += 25;
  else if (s.buyerSignals.complexity === 'medium') value += 10;
  if (s.projectFacts.budget) value += 15;

  let risk = 10;
  if (s.riskFlags.includes('angry_client')) {
    risk += 30;
    reasons.push('angry client');
  }
  if (s.riskFlags.includes('legal_or_guarantee')) {
    risk += 25;
    reasons.push('legal/guarantee');
  }
  if (s.riskFlags.includes('payment_problem')) risk += 25;
  if (s.confidence < 0.5) risk += 20;

  readiness = clamp(readiness);
  urgency = clamp(urgency);
  fit = clamp(fit);
  value = clamp(value);
  risk = clamp(risk);

  // Anger / a payment dispute / a legal-or-guarantee ask always means a human —
  // never let these run on autopilot even if the numeric risk is below threshold
  // (review fix: an angry refund lead was getting a qualification question).
  const forceRisky = s.riskFlags.some((r) => r === 'angry_client' || r === 'legal_or_guarantee' || r === 'payment_problem');

  let segment: LeadScore['segment'];
  if (s.riskFlags.includes('spam_or_abuse')) segment = 'spam';
  else if (forceRisky || risk >= env.BRAIN_RISK_HANDOFF_SCORE) segment = 'risky';
  else if (readiness >= 85) segment = 'ready_to_pay';
  else if (readiness >= 70) segment = 'hot';
  else if (readiness >= 45) segment = 'warm';
  else segment = 'cold';

  return { readiness, urgency, fit, value, risk, confidence: s.confidence, segment, reasons };
}
