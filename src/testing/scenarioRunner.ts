import { classifyDeterministic, SAFE_CLASSIFICATION } from '../agent/classifier';
import { extractLeadSignals } from '../agent/signals/signalExtractor';
import { extractProfilePatch } from '../agent/profile/profileExtractor';
import { mergeLeadProfile } from '../agent/profile/profileMerge';
import { emptyLeadProfile, type LeadProfile } from '../agent/profile/types';
import { buildDialogActionPlan } from '../agent/orchestrator/dialogOrchestrator';
import { buildHumanizerConfig, planQueueTiming } from '../agent/humanizer';
import type { HumanizerScenario } from '../agent/humanizer';

/**
 * Scenario Simulator / Test Lab (roadmap §14). Runs a scripted conversation
 * through the DETERMINISTIC pipeline (classify → signals → profile → orchestrator
 * → humanizer timing) with NO DB / Redis / Telegram / LLM, so the "Игорь bugs"
 * class (instant reply, no next step, re-asked field, wrong stage, invented
 * price, no burst debounce) is caught in a unit test instead of by eye.
 */

export interface ScenarioMessage {
  at: number;
  text: string;
}

export interface Scenario {
  name: string;
  messages: ScenarioMessage[];
  answerSpeedMode?: 'instant' | 'fast' | 'human_like' | 'custom';
  assertions: Record<string, unknown>;
}

export interface TurnResult {
  index: number;
  text: string;
  intent: string;
  producedReply: boolean;
  recentInboundCount: number;
  stage: string;
  scenario: HumanizerScenario;
  planScenario: string;
  actions: string[];
  askedFields: string[];
  missingFields: string[];
  requiresHumanApproval: boolean;
  queueDelayMs: number;
  totalDelayMs: number;
  shouldChunk: boolean;
}

export interface ScenarioReport {
  name: string;
  turns: TurnResult[];
  profile: LeadProfile;
}

const PLAN_TO_HUMANIZER_SCENARIO: Record<string, HumanizerScenario> = {
  quick: 'greeting',
  normal: 'normal_reply',
  complex: 'complex_project',
  brief_docx: 'brief_docx_analysis',
  payment: 'payment',
  offtopic: 'offtopic',
  handoff: 'handoff',
};

/** A message produces a reply unless another arrives within the burst window. */
function producesReply(messages: ScenarioMessage[], i: number, burstWindowMs: number): boolean {
  const next = messages[i + 1];
  return !next || next.at - messages[i].at > burstWindowMs;
}

export function runScenario(scenario: Scenario): ScenarioReport {
  const config = buildHumanizerConfig(null);
  const answerSpeedMode = scenario.answerSpeedMode ?? 'human_like';
  let profile = emptyLeadProfile();
  const turns: TurnResult[] = [];

  scenario.messages.forEach((message, i) => {
    const classification = classifyDeterministic(message.text) ?? { ...SAFE_CLASSIFICATION };
    const signals = extractLeadSignals({
      text: message.text,
      intent: classification.intent,
      knownFields: profile.conversation.doNotRepeat,
    });
    profile = mergeLeadProfile(profile, extractProfilePatch({ text: message.text, signals, intent: classification.intent }));

    const recentInboundCount = scenario.messages.filter((m, j) => j <= i && message.at - m.at <= 60_000).length;
    const plan = buildDialogActionPlan({
      leadId: 'sim',
      intent: classification.intent,
      profile,
      signals,
      isNewLead: i === 0,
    });
    const humanizerScenario = PLAN_TO_HUMANIZER_SCENARIO[plan.humanizer.scenario] ?? 'normal_reply';
    const timing = planQueueTiming({
      scenario: humanizerScenario,
      config: { ...config, nightSlowdownEnabled: false },
      answerSpeedMode,
      text: message.text,
      recentInboundCount,
    });
    const askAction = plan.actions.find((a) => a.type === 'ask_qualification_questions');

    turns.push({
      index: i,
      text: message.text,
      intent: classification.intent,
      producedReply: producesReply(scenario.messages, i, config.burstWindowMs),
      recentInboundCount,
      stage: plan.stage,
      scenario: humanizerScenario,
      planScenario: plan.humanizer.scenario,
      actions: plan.actions.map((a) => a.type),
      askedFields: ((askAction?.payload?.fields as string[]) ?? []),
      missingFields: signals.missingFields,
      requiresHumanApproval: plan.safety.requiresHumanApproval,
      queueDelayMs: timing.queueDelayMs,
      totalDelayMs: timing.totalDelayMs,
      shouldChunk: plan.humanizer.shouldChunk,
    });
  });

  return { name: scenario.name, turns, profile };
}
