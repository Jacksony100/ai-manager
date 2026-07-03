import type { LeadSignals } from '../signals/types';
import type { ExtractedSignals } from './brainTypes';

/**
 * Signal Extractor v2 (spec §4). Enriches the MVP LeadSignals + classifier intent
 * into the Brain's richer shape: multi-intent, buyer signals (urgency/readiness/
 * complexity), emotion and explicit questions. Deterministic, Cyrillic-safe.
 */

const SERVICE_HINT_MAP: Record<string, string> = {
  landing: 'landing',
  website: 'site',
  ecommerce: 'ecommerce',
  crm: 'crm',
  bot: 'telegram_bot',
  mini_app: 'mini_app',
  integration: 'automation',
  automation: 'automation',
  ai: 'ai_agent',
  saas: 'site',
  marketing: 'support',
};

function readiness(signals: LeadSignals, intent: string): ExtractedSignals['buyerSignals']['readiness'] {
  if (signals.buyingSignals.includes('asks_payment') || intent === 'payment_ready') return 'ready_to_pay';
  if (signals.buyingSignals.includes('ready_to_start')) return 'hot';
  if (signals.buyingSignals.includes('asks_price') || signals.buyingSignals.includes('asks_cases') || signals.budget) return 'warm';
  return 'cold';
}

function urgency(signals: LeadSignals, riskAngry: boolean): ExtractedSignals['buyerSignals']['urgency'] {
  const u = signals.deadline?.urgency;
  if (u === 'high' && riskAngry) return 'critical';
  if (u === 'high') return 'high';
  if (u === 'medium') return 'medium';
  return 'low';
}

function complexity(signals: LeadSignals): ExtractedSignals['buyerSignals']['complexity'] {
  const n = signals.serviceSignals.length;
  const heavy = signals.serviceSignals.some((s) => ['ecommerce', 'crm', 'saas', 'integration', 'ai', 'mini_app'].includes(s));
  if (n === 0) return 'unclear';
  if (heavy || n >= 3) return 'complex';
  if (n === 2) return 'medium';
  return 'simple';
}

function emotion(text: string, signals: LeadSignals): ExtractedSignals['emotion'] {
  const lower = text.toLowerCase();
  const angry = signals.riskSignals.includes('angry') || /!!!|бесит|ужас|отврат|развод|обман|хамств/i.test(lower);
  const positive = /спасибо|отлично|супер|класс|круто|здорово|благодар|👍|🙏|❤/i.test(lower);
  const skeptical = signals.objections.includes('compare_competitors') || signals.objections.includes('need_guarantee') || /докаж|правда\s+ли|а\s+точно|сомнева/i.test(lower);
  const confused = /не\s+понял|что\s+вы\s+имеете|не\s+ясно|запутал|как\s+это/i.test(lower);
  const rushed = signals.deadline?.urgency === 'high' || /срочно|быстрее|скорее|горит/i.test(lower);
  const friendly = /привет|добрый\s+день|здравствуй|рад/i.test(lower) || positive;

  const sentiment: ExtractedSignals['emotion']['sentiment'] = angry
    ? 'negative'
    : signals.objections.length > 0
      ? 'negative'
      : positive
        ? 'positive'
        : 'neutral';
  const tone: ExtractedSignals['emotion']['tone'] = angry
    ? 'angry'
    : confused
      ? 'confused'
      : skeptical
        ? 'skeptical'
        : rushed
          ? 'rushed'
          : friendly
            ? 'friendly'
            : 'calm';
  return { sentiment, tone };
}

function deriveIntents(signals: LeadSignals, intent: string): string[] {
  const intents = new Set<string>([intent]);
  if (signals.buyingSignals.includes('asks_price')) intents.add('price_question');
  if (signals.buyingSignals.includes('asks_payment')) intents.add('payment_ready');
  if (signals.buyingSignals.includes('asks_cases')) intents.add('portfolio_question');
  if (signals.buyingSignals.includes('sent_brief')) intents.add('brief_upload');
  if (signals.buyingSignals.includes('sent_receipt')) intents.add('receipt_upload');
  if (signals.deadline) intents.add('timeline_question');
  if (signals.objections.includes('expensive')) intents.add('objection_price');
  if (signals.objections.includes('thinking')) intents.add('objection_think');
  if (signals.objections.includes('compare_competitors') || signals.objections.includes('need_guarantee')) intents.add('objection_trust');
  if (signals.serviceSignals.length > 0 && intent !== 'off_topic') intents.add('project_request');
  return [...intents];
}

export interface ExtractBrainSignalsInput {
  text: string;
  intent: string;
  signals: LeadSignals;
}

export function extractBrainSignals(input: ExtractBrainSignalsInput): ExtractedSignals {
  const { text, intent, signals } = input;
  const riskAngry = signals.riskSignals.includes('angry');

  const serviceHints = [...new Set(signals.serviceSignals.map((s) => SERVICE_HINT_MAP[s] ?? 'unknown'))].filter((s) => s !== 'unknown');
  const explicitQuestions = (text.match(/[^.!?…]*\?/g) ?? []).map((q) => q.trim()).filter((q) => q.length > 2);
  // NB: identity_question is NOT a human request (the fixed routing answers «ты
  // бот?» honestly). A real human request is an explicit ask for менеджер/a manager.
  const riskFlags = new Set<string>(
    signals.riskSignals.map((r) =>
      r === 'legal' ? 'legal_or_guarantee' : r === 'angry' ? 'angry_client' : r === 'refund' ? 'payment_problem' : r === 'spam' || r === 'unsafe' ? 'spam_or_abuse' : r,
    ),
  );
  if (/можно\s+(?:с\s+)?менеджер|позов[аи][а-яё]*\s+(?:человек|менеджер|менеджер)|хочу\s+(?:поговорить\s+)?(?:с\s+)?(?:человек|менеджер|менеджер)|дайте\s+человека|позвать\s+живого/i.test(text)) {
    riskFlags.add('asks_for_human');
  }

  // Confidence: how much structured signal we actually recovered.
  let confidence = 0.4;
  if (signals.serviceSignals.length > 0) confidence += 0.2;
  if (signals.budget) confidence += 0.15;
  if (signals.deadline) confidence += 0.1;
  if (signals.buyingSignals.length > 0) confidence += 0.1;
  // A clear commercial intent is itself high-confidence even on a short message.
  if (['payment_ready', 'price_question', 'portfolio_request'].includes(intent)) confidence += 0.15;
  confidence = Math.min(0.95, confidence);

  return {
    intents: deriveIntents(signals, intent),
    serviceHints,
    projectFacts: {
      niche: undefined,
      task: signals.serviceSignals[0],
      deadline: signals.deadline?.raw,
      budget: signals.budget?.raw,
    },
    buyerSignals: {
      urgency: urgency(signals, riskAngry),
      readiness: readiness(signals, intent),
      priceSensitivity: signals.objections.includes('expensive') ? 'high' : 'unknown',
      complexity: complexity(signals),
    },
    emotion: emotion(text, signals),
    explicitQuestions,
    objections: signals.objections,
    riskFlags: [...riskFlags],
    missingFields: signals.missingFields,
    confidence,
  };
}
