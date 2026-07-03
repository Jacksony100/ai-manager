import { describe, expect, it } from 'vitest';
import { extractLeadSignals } from '../src/agent/signals/signalExtractor';
import { extractBrainSignals } from '../src/agent/brain/signalExtractor';
import { buildDossier } from '../src/agent/brain/leadDossier';
import { scoreLead } from '../src/agent/brain/leadScoring';
import { chooseGoal } from '../src/agent/brain/goalManager';
import { planStrategy } from '../src/agent/brain/strategyPlanner';
import { buildBrainContext } from '../src/agent/brain/brainContext';
import { critiqueReply } from '../src/agent/brain/replyCritic2';
import { emptyLeadProfile, type LeadProfile } from '../src/agent/profile/types';
import { mergeLeadProfile } from '../src/agent/profile/profileMerge';

function plan(text: string, intent: string, profile: LeadProfile = emptyLeadProfile(), stage = 'greeting') {
  const mvp = extractLeadSignals({ text, intent, knownFields: profile.conversation.doNotRepeat });
  const signals = extractBrainSignals({ text, intent, signals: mvp });
  const dossier = buildDossier({ profile, signals });
  const score = scoreLead({ signals, dossier });
  const goal = chooseGoal({ stage, signals, dossier, score });
  const context = buildBrainContext({ leadId: 'l', status: 'qualifying', stage, latestText: text, history: [], briefExists: false, briefMissing: [], profile });
  return { plan: planStrategy({ context, signals, dossier, score, goal }), dossier };
}

describe('Brain Strategy Planner (spec §9, §12)', () => {
  it('a price lead → give_price_range with a single question + normal humanizer scenario', () => {
    const { plan: p } = plan('нужен лендинг для барбершопа, сколько стоит?', 'price_question');
    expect(p.primaryGoal).toBe('give_price_range');
    expect(p.responseStrategy.questionToAsk).toBeTruthy();
    expect(p.responseStrategy.mustNotSay.join(' ')).toMatch(/точн.*цен/i);
    expect(p.humanizerHints.scenario).toBe('normal');
  });

  it('never re-asks a field the profile already knows (no-repeat rule)', () => {
    const profile = mergeLeadProfile(emptyLeadProfile(), { conversation: { doNotRepeat: ['budget', 'niche', 'task'] } });
    const { plan: p } = plan('а ещё вопрос по цене?', 'price_question', profile);
    // Only deadline could remain; the budget/niche/task questions must not appear.
    expect(p.responseStrategy.questionToAsk ?? '').not.toMatch(/бюджет|ниш|что за бизнес/i);
  });

  it('a payment-ready lead is NOT smothered with a question (spec DoD)', () => {
    const profile = mergeLeadProfile(emptyLeadProfile(), { project: { serviceType: 'website' }, sales: { readiness: 'ready_to_start' } });
    const { plan: p } = plan('ок, куда оплатить?', 'payment_ready', profile, 'payment_offer');
    expect(p.primaryGoal).toBe('offer_payment_method');
    expect(p.responseStrategy.questionToAsk).toBeUndefined();
    expect(p.humanizerHints.scenario).toBe('payment');
    expect(p.humanizerHints.firstChunkType).toBe('payment');
  });

  it('an explicit human request → handoff + requires approval', () => {
    const { plan: p } = plan('можно с менеджером обсудить детали?', 'business_lead');
    expect(p.primaryGoal).toBe('schedule_call_or_handoff');
    expect(p.safety.requiresApproval).toBe(true);
    expect(p.nextBestAction.type).toBe('handoff');
    expect(p.humanizerHints.scenario).toBe('handoff');
  });

  it('low confidence → requires approval', () => {
    const { plan: p } = plan('мне нужно кое-что обсудить', 'business_lead');
    expect(p.safety.requiresApproval).toBe(true);
    expect(p.safety.approvalReason).toMatch(/confidence|risk/i);
  });
});

describe('Brain Reply Critic 2.0 (spec §17)', () => {
  const forPrice = () => plan('нужен лендинг, сколько стоит?', 'price_question');

  it('blocks a hallucinated exact price when only a range is allowed', () => {
    const { plan: p, dossier } = forPrice();
    const critic = critiqueReply({ draft: { text: 'Это будет стоить 80 000 рублей под ключ.', usedFacts: [] }, plan: p, dossier });
    expect(critic.issues.some((i) => i.type === 'hallucinated_price')).toBe(true);
    expect(critic.requiresApproval).toBe(true);
  });

  it('flags too many questions', () => {
    const { plan: p, dossier } = forPrice();
    const critic = critiqueReply({ draft: { text: 'Какая ниша? А какой бюджет? И когда запуск?', usedFacts: [] }, plan: p, dossier });
    expect(critic.issues.some((i) => i.type === 'too_many_questions')).toBe(true);
  });

  it('never lets an identity leak reach the client (safeText is a clean redirect)', () => {
    const { plan: p, dossier } = forPrice();
    const critic = critiqueReply({ draft: { text: 'Я ChatGPT от OpenAI, помогаю вам.', usedFacts: [] }, plan: p, dossier });
    expect(critic.safeText.toLowerCase()).not.toMatch(/chatgpt|openai/);
    expect(critic.ok).toBe(false);
  });

  it('catches slang exact prices «80к» and «5000 р» (review fix)', () => {
    const { plan: p, dossier } = forPrice();
    for (const text of ['Сделаю за 80к под ключ.', 'Стоит 5000 р без НДС.']) {
      const critic = critiqueReply({ draft: { text, usedFacts: [] }, plan: p, dossier });
      expect(critic.issues.some((i) => i.type === 'hallucinated_price'), text).toBe(true);
    }
  });

  it('does NOT flag a legitimate numeric range «70000-90000 ₽» (review fix)', () => {
    const { plan: p, dossier } = forPrice();
    const critic = critiqueReply({ draft: { text: 'Такой проект обычно 70000-90000 ₽ в зависимости от объёма.', usedFacts: [] }, plan: p, dossier });
    expect(critic.issues.some((i) => i.type === 'hallucinated_price')).toBe(false);
  });

  it('a ready_to_pay lead is never handed a qualification question (review fix)', () => {
    const profile = mergeLeadProfile(emptyLeadProfile(), { sales: { readiness: 'ready_to_start' } });
    // «куда оплатить» → payment_ready signal → readiness forced to ready_to_pay.
    const { plan: p } = plan('куда оплатить?', 'payment_ready', profile, 'payment_offer');
    expect(p.score.segment).toBe('ready_to_pay');
    expect(p.responseStrategy.questionToAsk).toBeUndefined();
  });

  it('passes a clean range-only reply with one question', () => {
    const { plan: p, dossier } = forPrice();
    const critic = critiqueReply({
      draft: { text: 'Да, лендинг под барбершоп сделаем. По цене корректно дать вилку: от простого посадочника до версии с заявками. Есть уже фото и тексты?', usedFacts: [] },
      plan: p,
      dossier,
    });
    expect(critic.issues.some((i) => i.type === 'hallucinated_price')).toBe(false);
    expect(critic.requiresApproval).toBe(false);
  });
});
