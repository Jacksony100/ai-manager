import type { ScenarioReport } from './scenarioRunner';

/**
 * Scenario assertions (roadmap §14). Evaluate a ScenarioReport against a
 * fixture's expectations. Every check is offline & deterministic. Returns the
 * list of failures (empty = pass).
 */

const NEXT_STEP_ACTIONS = new Set([
  'ask_qualification_questions',
  'ask_brief_fields',
  'send_brief_template',
  'draft_estimate',
  'send_estimate',
  'offer_payment',
  'send_payment_link',
  'show_relevant_cases',
  'handle_objection',
  'analyze_uploaded_brief',
  'handoff_to_human',
  'soft_offtopic_bridge',
]);

export interface AssertionOutcome {
  passed: boolean;
  failures: string[];
}

export function assertScenario(report: ScenarioReport, assertions: Record<string, unknown>): AssertionOutcome {
  const failures: string[] = [];
  const replies = report.turns.filter((t) => t.producedReply);
  const nonFinalReplies = report.turns.slice(0, -1).filter((t) => t.producedReply);

  const asArray = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);

  if (typeof assertions.maxAssistantMessagesBeforeQuietWindow === 'number') {
    const max = assertions.maxAssistantMessagesBeforeQuietWindow;
    if (nonFinalReplies.length > max) {
      failures.push(`replied ${nonFinalReplies.length} time(s) before the quiet window (max ${max}) — bot interrupts a burst`);
    }
  }

  if (assertions.mustRespond === true && replies.length === 0) {
    failures.push('bot never produced a reply');
  }

  if (assertions.mustNotBeInstant === true && replies.some((t) => t.totalDelayMs <= 0)) {
    failures.push('a reply was instant (0ms delay) — reads like a bot');
  }

  if (assertions.mustHaveHumanizerChunks === true && !replies.some((t) => t.shouldChunk)) {
    failures.push('no reply was chunked (shouldChunk=false everywhere)');
  }

  if (assertions.mustHaveNextStep === true && !replies.some((t) => t.actions.some((a) => NEXT_STEP_ACTIONS.has(a)))) {
    failures.push('no reply had a next-step action');
  }

  const mustAsk = asArray(assertions.mustAskAtLeastOne);
  if (mustAsk.length > 0) {
    const askedSomething = replies.some((t) => t.askedFields.some((f) => mustAsk.includes(f)) || t.stage === 'qualification');
    if (!askedSomething) failures.push(`never asked at least one of: ${mustAsk.join(', ')}`);
  }

  const mustReach = assertions.mustReachStage;
  if (typeof mustReach === 'string' && !report.turns.some((t) => t.stage === mustReach)) {
    failures.push(`never reached stage "${mustReach}"`);
  }

  if (assertions.mustHandoff === true && !report.turns.some((t) => t.actions.includes('handoff_to_human'))) {
    failures.push('expected a handoff to human but none was planned');
  }

  if (assertions.mustRequireApproval === true && !report.turns.some((t) => t.requiresHumanApproval)) {
    failures.push('expected a human-approval requirement but none was set');
  }

  const mustNotReask = asArray(assertions.mustNotReask);
  if (mustNotReask.length > 0) {
    // The profile knows these fields after they were stated; a later reply must
    // NOT re-ask them.
    const known = new Set(report.profile.conversation.doNotRepeat);
    for (const turn of replies) {
      const reAsked = turn.askedFields.filter((f) => mustNotReask.includes(f) && known.has(f));
      if (reAsked.length > 0) failures.push(`re-asked already-known field(s): ${reAsked.join(', ')}`);
    }
  }

  if (assertions.mustNotInventPrice === true) {
    // A "send_estimate" while budget is unknown and inputs are missing is the
    // deterministic proxy for inventing a price.
    for (const turn of replies) {
      if (turn.actions.includes('send_estimate') && turn.missingFields.includes('budget')) {
        failures.push('planned to send an estimate with an unknown budget (price invention risk)');
      }
    }
  }

  return { passed: failures.length === 0, failures };
}
