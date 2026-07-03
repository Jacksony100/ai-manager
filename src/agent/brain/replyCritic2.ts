import { env } from '../../config/env';
import { reviewReply } from '../critic/replyCritic';
import type { BrainCriticIssue, BrainCriticResult, BrainPlan, DraftReply, LeadDossier } from './brainTypes';

/**
 * Reply Critic 2.0 (spec §17). The final gate before the Humanizer: folds in the
 * MVP Reply Critic (identity/overpromise/fake-link/too-long/robotic/no-next-step/
 * repeated-question/wrong-stage) and adds Brain checks — a hallucinated exact
 * price when the plan only allows a range, and too many questions. A hallucinated
 * price can't be safely auto-fixed, so it routes to human approval. Pure.
 */

const SEGMENT_TO_READINESS: Record<BrainPlan['score']['segment'], string> = {
  cold: 'researching',
  warm: 'comparing',
  hot: 'ready_to_start',
  ready_to_pay: 'payment_ready',
  vip: 'ready_to_start',
  risky: 'researching',
  spam: 'researching',
};

// A concrete ruble figure («80 000 рублей», «за 80000 ₽», «80к», «5000 р»).
// Flagged as a hallucinated EXACT price only when there is NO range/hedge — «вилка
// от X до Y», «примерно X», «около X», or a numeric range «X-Y»/«X до Y».
const RUBLE_FIGURE = /\d[\d\s.,]*\s*(?:₽|руб|р\.|р(?![а-яёa-z])|к(?![а-яёa-z])|тыс)/i;
const PRICE_HEDGE = /вилк|ориентир|примерн|около|порядк|от\s+\d|~|плюс[\s-]*минус|завис|диапазон|в\s+районе|начина/i;
// Two numbers joined by a dash / «до» is a range, not an exact price.
const NUMERIC_RANGE = /\d[\d\s.,]{1,}\s*(?:[-–—]|до)\s*\d/;

export interface CritiqueReplyInput {
  draft: DraftReply;
  plan: BrainPlan;
  dossier: LeadDossier;
}

export function critiqueReply(input: CritiqueReplyInput): BrainCriticResult {
  const { draft, plan, dossier } = input;
  const base = reviewReply({
    draft: draft.text,
    readiness: SEGMENT_TO_READINESS[plan.score.segment],
    doNotRepeat: dossier.doNotRepeat,
  });

  const issues: BrainCriticIssue[] = base.issues.map((i) => ({ type: i.code, severity: i.severity, message: i.message }));
  let requiresApproval = base.requiresHumanApproval || plan.safety.requiresApproval;

  // Brain check 1: exact price when the plan forbids it (give_price_range).
  const priceForbidden = plan.primaryGoal === 'give_price_range' || plan.responseStrategy.mustNotSay.some((m) => /точн.*цен|финальн.*цен/i.test(m));
  const isRange = PRICE_HEDGE.test(base.safeText) || NUMERIC_RANGE.test(base.safeText);
  if (priceForbidden && RUBLE_FIGURE.test(base.safeText) && !isRange) {
    issues.push({ type: 'hallucinated_price', severity: 'high', message: 'exact ruble price where only a range is allowed' });
    requiresApproval = true;
  }

  // Brain check 2: too many questions.
  const questionCount = (base.safeText.match(/\?/g) ?? []).length;
  if (questionCount > env.BRAIN_MAX_QUESTIONS_PER_REPLY) {
    issues.push({ type: 'too_many_questions', severity: 'medium', message: `${questionCount} questions (max ${env.BRAIN_MAX_QUESTIONS_PER_REPLY})` });
  }

  const hasHigh = issues.some((i) => i.severity === 'high' || i.severity === 'critical');
  const score = Math.max(0, base.score - (issues.length - base.issues.length) * 15);

  return {
    ok: !requiresApproval && !hasHigh && score >= 70,
    score,
    issues,
    repairedText: base.fixedText,
    requiresApproval,
    safeText: base.safeText,
  };
}
