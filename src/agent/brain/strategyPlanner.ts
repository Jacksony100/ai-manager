import { randomUUID } from 'node:crypto';
import { env } from '../../config/env';
import type { BrainContext } from './brainContext';
import type {
  BrainGoal,
  BrainNextActionType,
  BrainPlan,
  BrainStage,
  ExtractedSignals,
  LeadDossier,
  LeadScore,
} from './brainTypes';

/**
 * Strategy Planner (spec §9). The "brain": assembles the internal BrainPlan
 * (stage, goal, next action, response strategy, safety, humanizer hints) — NOT
 * the final text. Includes inline question-intelligence (§12): never asks a field
 * that is already known or was already asked. Pure.
 */

const GOAL_TO_ACTION: Record<BrainGoal, BrainNextActionType> = {
  acknowledge_and_clarify: 'ask_question',
  collect_key_fact: 'ask_question',
  recommend_service: 'reply_only',
  show_relevant_case: 'reply_only',
  give_price_range: 'reply_only',
  prepare_estimate: 'create_estimate',
  send_brief: 'send_brief',
  analyze_brief: 'analyze_brief',
  handle_objection: 'reply_only',
  offer_payment_method: 'send_payment_options',
  send_payment_link: 'create_payment_link',
  review_receipt: 'reply_only',
  schedule_call_or_handoff: 'handoff',
  recover_silent_lead: 'reply_only',
  close_unqualified: 'reply_only',
  smalltalk_bridge_back: 'reply_only',
};

const QUESTION_FOR_FIELD: Record<string, string> = {
  budget: 'Чтобы не гадать по цене: ориентируетесь на быстрый MVP или сразу нормальную версию с запасом?',
  deadline: 'По срокам ориентир есть, к какой дате хотите запустить?',
  niche: 'Подскажите нишу, что за бизнес и что продаёте?',
  task: 'Что именно нужно: сайт, бот, CRM или автоматизация?',
};

const NO_QUESTION_GOALS = new Set<BrainGoal>([
  'offer_payment_method',
  'send_payment_link',
  'review_receipt',
  'analyze_brief',
  'schedule_call_or_handoff',
  'smalltalk_bridge_back',
]);

/** Question Intelligence (§12): the single most useful question, or none. */
function chooseQuestion(goal: BrainGoal, dossier: LeadDossier): string | undefined {
  if (env.BRAIN_MAX_QUESTIONS_PER_REPLY < 1) return undefined;
  if (NO_QUESTION_GOALS.has(goal)) return undefined; // don't smother a hot/paying lead
  const candidate = dossier.missing.find((f) => !dossier.doNotRepeat.includes(f) && !dossier.questionsAlreadyAsked.includes(f));
  return candidate ? QUESTION_FOR_FIELD[candidate] : undefined;
}

function stageAfter(goal: BrainGoal, stageBefore: string): BrainStage {
  switch (goal) {
    case 'schedule_call_or_handoff':
      return 'handoff';
    case 'offer_payment_method':
    case 'send_payment_link':
      return 'payment_offer';
    case 'review_receipt':
      return 'receipt_review';
    case 'analyze_brief':
      return 'needs_analysis';
    case 'prepare_estimate':
      return 'estimate_draft';
    case 'give_price_range':
    case 'collect_key_fact':
      return 'qualification';
    case 'recommend_service':
      return 'service_recommendation';
    default:
      return (stageBefore as BrainStage) || 'qualification';
  }
}

function humanizerScenario(goal: BrainGoal, signals: ExtractedSignals): BrainPlan['humanizerHints']['scenario'] {
  if (goal === 'schedule_call_or_handoff') return 'handoff';
  if (goal === 'smalltalk_bridge_back' || signals.intents.includes('offtopic')) return 'offtopic';
  if (goal === 'offer_payment_method' || goal === 'send_payment_link' || goal === 'review_receipt') return 'payment';
  if (goal === 'analyze_brief') return 'brief_docx';
  if (signals.buyerSignals.complexity === 'complex') return 'complex';
  if (goal === 'acknowledge_and_clarify') return 'quick';
  return 'normal';
}

const GOAL_STRATEGY: Partial<Record<BrainGoal, { mustSay: string[]; mustNotSay: string[] }>> = {
  give_price_range: { mustSay: ['дать вилку, а не финальную цену', 'обозначить, от чего зависит цена'], mustNotSay: ['точная цена без вводных', 'гарантия результата'] },
  handle_objection: { mustSay: ['признать возражение', 'предложить этапность или MVP'], mustNotSay: ['спорить с клиентом', 'давить'] },
  offer_payment_method: { mustSay: ['спросить удобный способ оплаты (ЮKassa или СБП)'], mustNotSay: ['снова просить бриф', 'придумывать ссылку на оплату'] },
  analyze_brief: { mustSay: ['что понял из брифа', 'следующий шаг'], mustNotSay: ['спрашивать поля, которые уже есть в брифе'] },
  schedule_call_or_handoff: { mustSay: ['передам менеджеру кратко: задача, сроки, что обсудили'], mustNotSay: ['продолжать автопилотом как ни в чём не бывало'] },
  show_relevant_case: { mustSay: ['один релевантный proof point'], mustNotSay: ['портфолио-простыня', 'выдуманный кейс'] },
};

const DEFAULT_MUST_NOT_SAY = ['точная цена без источника', 'гарантия результата', 'раскрывать, что это бот/модель'];

export interface PlanStrategyInput {
  context: BrainContext;
  signals: ExtractedSignals;
  dossier: LeadDossier;
  score: LeadScore;
  goal: BrainGoal;
}

export function planStrategy(input: PlanStrategyInput): BrainPlan {
  const { context, signals, dossier, score, goal } = input;
  // Never attach a qualification question to a lead who is ready to pay — even if
  // the goal fell back to give_price_range with no facts (review fix).
  const question = score.segment === 'ready_to_pay' ? undefined : chooseQuestion(goal, dossier);
  const action = GOAL_TO_ACTION[goal];

  // --- safety ---
  const riskLevel: BrainPlan['safety']['riskLevel'] =
    signals.riskFlags.includes('angry_client') && signals.riskFlags.includes('legal_or_guarantee')
      ? 'critical'
      : score.segment === 'risky' || signals.riskFlags.includes('legal_or_guarantee')
        ? 'high'
        : score.risk >= 40
          ? 'medium'
          : 'low';
  const mode = env.BRAIN_AUTOPILOT_MODE;
  let requiresApproval = false;
  let approvalReason: string | undefined;
  if (goal === 'schedule_call_or_handoff' || riskLevel === 'high' || riskLevel === 'critical') {
    requiresApproval = true;
    approvalReason = `risk ${riskLevel}`;
  } else if (signals.confidence < env.BRAIN_LOW_CONFIDENCE_HANDOFF) {
    requiresApproval = true;
    approvalReason = 'low confidence';
  } else if (mode === 'off' || mode === 'draft') {
    requiresApproval = true;
    approvalReason = `autopilot ${mode}`;
  } else if (mode === 'safe' && (goal === 'prepare_estimate' || goal === 'send_payment_link' || goal === 'offer_payment_method')) {
    requiresApproval = true;
    approvalReason = 'safe mode: needs approval for money steps';
  }

  const strat = GOAL_STRATEGY[goal];
  const length: BrainPlan['responseStrategy']['length'] =
    score.segment === 'ready_to_pay' || goal === 'offer_payment_method' || goal === 'schedule_call_or_handoff'
      ? 'short'
      : goal === 'analyze_brief' || signals.buyerSignals.complexity === 'complex'
        ? 'detailed'
        : 'medium';

  const structure: BrainPlan['responseStrategy']['structure'] = [];
  structure.push('ack');
  if (signals.explicitQuestions.length > 0) structure.push('answer');
  if (goal === 'give_price_range' || goal === 'prepare_estimate') structure.push('price');
  if (goal === 'show_relevant_case') structure.push('case');
  if (goal === 'handle_objection') structure.push('reasoning');
  if (question) structure.push('question');
  if (goal === 'schedule_call_or_handoff') structure.push('handoff');
  else structure.push('next_step');

  return {
    planId: randomUUID(),
    leadId: context.leadId,
    stageBefore: context.stage,
    stageAfterSuggested: stageAfter(goal, context.stage),
    primaryGoal: goal,
    nextBestAction: {
      type: requiresApproval && (riskLevel === 'high' || riskLevel === 'critical' || goal === 'schedule_call_or_handoff') ? 'handoff' : action,
      reason: `goal=${goal}; segment=${score.segment}; missing=${dossier.missing.join('/') || 'none'}`,
      confidence: signals.confidence,
    },
    responseStrategy: {
      tone: score.segment === 'risky' ? 'calm' : goal === 'handle_objection' ? 'supportive' : score.readiness >= 70 ? 'confident' : 'friendly',
      length,
      structure,
      mustSay: strat?.mustSay ?? [],
      mustNotSay: [...(strat?.mustNotSay ?? []), ...DEFAULT_MUST_NOT_SAY],
      questionToAsk: question,
    },
    score,
    safety: { confidence: signals.confidence, riskLevel, requiresApproval, approvalReason },
    humanizerHints: {
      scenario: humanizerScenario(goal, signals),
      chunkStyle: length === 'short' ? 'single' : length === 'detailed' ? 'multi_step' : 'two_step',
      firstChunkType:
        goal === 'schedule_call_or_handoff' ? 'handoff' : goal === 'offer_payment_method' || goal === 'send_payment_link' ? 'payment' : signals.explicitQuestions.length > 0 ? 'answer' : 'ack',
    },
    adminNotes: buildAdminNotes({ goal, dossier, score, question }),
  };
}

function buildAdminNotes(input: { goal: BrainGoal; dossier: LeadDossier; score: LeadScore; question?: string }): string[] {
  const notes: string[] = [];
  const facts = Object.entries(input.dossier.facts).filter(([, v]) => v);
  notes.push(`Сегмент: ${input.score.segment} (readiness ${input.score.readiness}, urgency ${input.score.urgency}, risk ${input.score.risk}).`);
  if (facts.length > 0) notes.push(`Известно: ${facts.map(([k, v]) => `${k}=${v}`).join(', ')}.`);
  if (input.dossier.missing.length > 0) notes.push(`Не хватает: ${input.dossier.missing.join(', ')}.`);
  notes.push(`Цель: ${input.goal}.`);
  if (input.question) notes.push(`Следующий вопрос: ${input.question}`);
  if (input.dossier.doNotRepeat.length > 0) notes.push(`НЕ переспрашивать: ${input.dossier.doNotRepeat.join(', ')}.`);
  return notes;
}
