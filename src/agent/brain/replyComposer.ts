import type { Brief } from '@prisma/client';
import { generateBusinessResponse, type HistoryMessage } from '../responseGenerator';
import type { ClassificationResult } from '../classifier';
import type { Product } from '../offerEngine';
import type { BrainPlan, DraftReply } from './brainTypes';

/**
 * Reply Composer 2.0 (spec §16). BrainPlan is the skeleton; the composer turns it
 * into менеджер's actual speech. Phase 1 reuses the existing generator with a
 * Brain-derived directive (goal / tone / mustSay / mustNotSay / the one question)
 * so the LLM "thinks inside the structure" instead of improvising from scratch.
 */

function brainGuidance(plan: BrainPlan): string {
  const s = plan.responseStrategy;
  const lines = [
    `ПЛАН ОТВЕТА (Brain, приоритет): цель — ${plan.primaryGoal}; тон — ${s.tone}; длина — ${s.length}.`,
    s.mustSay.length > 0 ? `ОБЯЗАТЕЛЬНО: ${s.mustSay.join('; ')}.` : '',
    `НЕЛЬЗЯ: ${s.mustNotSay.join('; ')}.`,
    s.questionToAsk ? `Задай в конце ОДИН вопрос: «${s.questionToAsk}»` : 'Не задавай лишних вопросов — веди к следующему шагу.',
    'Один понятный следующий шаг. Пиши как менеджер: коротко, живо, без канцелярита и без markdown.',
  ];
  return lines.filter(Boolean).join('\n');
}

export interface ComposeReplyInput {
  plan: BrainPlan;
  latestText: string;
  history: HistoryMessage[];
  classification: ClassificationResult;
  brief: Partial<Brief>;
  offer?: Product | null;
  leadMemory?: string | null;
  profileBlock?: string | null;
}

export interface ComposeReplyDeps {
  generate?: typeof generateBusinessResponse;
}

export async function composeReply(input: ComposeReplyInput, deps: ComposeReplyDeps = {}): Promise<DraftReply> {
  const generate = deps.generate ?? generateBusinessResponse;
  const text = await generate({
    latestText: input.latestText,
    history: input.history,
    classification: input.classification,
    brief: input.brief,
    offer: input.offer,
    leadMemory: input.leadMemory,
    profileBlock: input.profileBlock,
    brainGuidance: brainGuidance(input.plan),
  });

  // usedFacts: whatever the plan asserted it knew (keys with values in adminNotes).
  const usedFacts = input.plan.adminNotes
    .filter((n) => n.startsWith('Известно:'))
    .join(' ')
    .replace('Известно:', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return { text, usedFacts };
}
