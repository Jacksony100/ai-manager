import { env } from '../../config/env';
import { validateAssistantReply } from '../replyValidator';
import { humanizeText } from '../humanizer/humanizeText';
import { lightRewrite } from './rewriteBadReply';
import {
  detectNoNextStep,
  detectRepeatedQuestions,
  detectTooLong,
  detectTooRobotic,
  detectWrongStagePayment,
} from './rules';

/**
 * Reply Critic / QA gate (roadmap §4). The final check before the Humanizer: it
 * folds in the existing safety validator (identity/PII/overpromise/fake-link) and
 * adds sales-quality rules (too long/robotic, no next step, repeated question,
 * wrong stage). Produces a score, the safe/fixed text, and whether the owner must
 * approve. Deterministic — an LLM rewrite can be layered on later.
 */

export const CRITIC_CODES = [
  'too_long',
  'too_robotic',
  'no_next_step',
  'repeated_question',
  'price_hallucination',
  'overpromise',
  'identity_leak',
  'unsafe',
  'wrong_stage',
  'stale_context',
] as const;
export type CriticCode = (typeof CRITIC_CODES)[number];

export interface ReplyCriticIssue {
  code: CriticCode;
  severity: 'low' | 'medium' | 'high';
  message: string;
}

export interface ReplyCriticResult {
  ok: boolean;
  score: number;
  issues: ReplyCriticIssue[];
  /** A cleaned/rewritten reply when a quality fix was applied (else undefined). */
  fixedText?: string;
  requiresHumanApproval: boolean;
  /** Always-safe text (safety-sanitized). The caller sends fixedText ?? safeText. */
  safeText: string;
  /** Proposed draft to show the admin when requiresHumanApproval. */
  proposedDraft: string;
}

const SEVERITY_WEIGHT: Record<ReplyCriticIssue['severity'], number> = { low: 5, medium: 15, high: 40 };

const VALIDATOR_ISSUE_MAP: Record<string, ReplyCriticIssue> = {
  model_or_prompt_leak: { code: 'identity_leak', severity: 'high', message: 'leaked model/prompt/tech' },
  false_identity_claim: { code: 'identity_leak', severity: 'high', message: 'claimed to be the owner/human' },
  secret_or_pii_leak: { code: 'unsafe', severity: 'high', message: 'secret/PII leak' },
  overpromise_needs_owner: { code: 'overpromise', severity: 'high', message: 'promise only the owner may make' },
  fake_payment_link_removed: { code: 'price_hallucination', severity: 'low', message: 'fabricated payment link (removed)' },
  trimmed_length: { code: 'too_long', severity: 'low', message: 'trimmed over-long reply' },
  too_many_sentences: { code: 'too_long', severity: 'low', message: 'too many sentences' },
  empty_reply: { code: 'no_next_step', severity: 'low', message: 'empty reply (redirected)' },
  off_topic: { code: 'wrong_stage', severity: 'low', message: 'off-topic (redirected)' },
};

export interface ReviewReplyInput {
  draft: string;
  intent?: string | null;
  allowedTopic?: boolean;
  readiness?: string;
  doNotRepeat?: string[];
}

export function reviewReply(input: ReviewReplyInput): ReplyCriticResult {
  const validation = validateAssistantReply(input.draft, {
    intent: input.intent ?? null,
    allowedTopic: input.allowedTopic ?? true,
  });

  const issues: ReplyCriticIssue[] = validation.issues.map(
    (code) => VALIDATOR_ISSUE_MAP[code] ?? { code: 'wrong_stage' as CriticCode, severity: 'low', message: code },
  );

  // A commitment only the owner may make → straight to approval; skip quality rules.
  if (validation.routeToHuman) {
    return {
      ok: false,
      score: Math.max(0, 100 - issues.reduce((s, i) => s + SEVERITY_WEIGHT[i.severity], 0)),
      issues,
      requiresHumanApproval: true,
      safeText: validation.sanitized,
      proposedDraft: validation.sanitized,
    };
  }

  // Output-form rules run on the safety-sanitized + humanized text; intent rules
  // (re-asked field, payment-too-early) run on the ORIGINAL draft — the safety
  // layer may have already stripped a fake payment clause the model shouldn't
  // have written. humanizeText removes canned AI "tells" (sycophancy, dead
  // closers, corporate filler) so every generated reply that reaches the client
  // has already been de-robotized (gated by REPLY_HUMANIZE_ENABLED).
  const base = env.REPLY_HUMANIZE_ENABLED ? humanizeText(validation.sanitized) : validation.sanitized;
  if (detectTooLong(base)) issues.push({ code: 'too_long', severity: 'medium', message: 'reply is too long' });
  if (detectTooRobotic(base)) issues.push({ code: 'too_robotic', severity: 'medium', message: 'reads like a bot / markdown' });
  if (detectNoNextStep(base)) issues.push({ code: 'no_next_step', severity: 'medium', message: 'no next step / CTA' });
  for (const field of detectRepeatedQuestions(input.draft, input.doNotRepeat ?? [])) {
    issues.push({ code: 'repeated_question', severity: 'medium', message: `re-asks known field: ${field}` });
  }
  if (detectWrongStagePayment(input.draft, input.readiness)) {
    issues.push({ code: 'wrong_stage', severity: 'medium', message: 'pushes payment too early' });
  }

  const needsRewrite =
    base !== input.draft || issues.some((i) => i.code === 'too_long' || i.code === 'too_robotic');
  const fixedText = needsRewrite ? lightRewrite(base) : undefined;

  const score = Math.max(0, 100 - issues.reduce((s, i) => s + SEVERITY_WEIGHT[i.severity], 0));
  const hasHigh = issues.some((i) => i.severity === 'high');

  return {
    ok: score >= 70 && !hasHigh,
    score,
    issues,
    fixedText,
    requiresHumanApproval: false,
    safeText: base,
    proposedDraft: base,
  };
}
