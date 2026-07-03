import { describe, expect, it } from 'vitest';
import { extractLeadSignals } from '../src/agent/signals/signalExtractor';
import { extractBrainSignals } from '../src/agent/brain/signalExtractor';
import { buildDossier } from '../src/agent/brain/leadDossier';
import { scoreLead } from '../src/agent/brain/leadScoring';
import { chooseGoal } from '../src/agent/brain/goalManager';
import { emptyLeadProfile, type LeadProfile } from '../src/agent/profile/types';
import { mergeLeadProfile } from '../src/agent/profile/profileMerge';

function core(text: string, intent: string, profile: LeadProfile = emptyLeadProfile()) {
  const mvp = extractLeadSignals({ text, intent, knownFields: profile.conversation.doNotRepeat });
  const signals = extractBrainSignals({ text, intent, signals: mvp });
  const dossier = buildDossier({ profile, signals });
  const score = scoreLead({ signals, dossier });
  const goal = chooseGoal({ stage: profile.sales.readiness === 'payment_ready' ? 'payment_offer' : 'greeting', signals, dossier, score });
  return { signals, dossier, score, goal };
}

describe('Brain Signal Extractor v2 (spec §4)', () => {
  it('extracts multi-intent, buyer signals and emotion for a price+timeline ask', () => {
    const { signals } = core('Хочу сайт для салона, желательно за неделю, сколько стоит?', 'price_question');
    expect(signals.intents).toEqual(expect.arrayContaining(['price_question', 'timeline_question', 'project_request']));
    expect(signals.serviceHints).toContain('site');
    expect(['medium', 'high']).toContain(signals.buyerSignals.urgency);
    expect(signals.buyerSignals.readiness).toBe('warm');
    expect(signals.explicitQuestions.length).toBeGreaterThan(0);
  });

  it('flags an explicit human request (not an identity question)', () => {
    expect(core('можно с менеджером обсудить?', 'business_lead').signals.riskFlags).toContain('asks_for_human');
    // «ты бот?» is answered by the fixed routing — not a human-request handoff.
    expect(core('а ты бот?', 'identity_sensitive').signals.riskFlags).not.toContain('asks_for_human');
  });
});

describe('Brain Lead Scoring (spec §7)', () => {
  it('segments a payment-ready lead as ready_to_pay/hot', () => {
    const { score } = core('всё ок, куда оплатить?', 'payment_ready');
    expect(score.readiness).toBeGreaterThanOrEqual(70);
    expect(['hot', 'ready_to_pay']).toContain(score.segment);
  });

  it('segments an angry/legal lead as risky', () => {
    const { score } = core('это развод, верните деньги, иначе суд', 'business_lead');
    expect(score.risk).toBeGreaterThanOrEqual(50);
    expect(score.segment).toBe('risky');
  });

  it('a cold vague greeting scores low readiness', () => {
    expect(core('здравствуйте', 'business_lead').score.segment).toBe('cold');
  });

  it('an angry refund lead is risky even with a low numeric risk (review fix)', () => {
    // «сайт» raises confidence above the low-confidence gate; anger+refund must
    // STILL force a risky segment + handoff.
    const { score, goal } = core('Верните деньги за сайт, вы обманщики!', 'business_lead');
    expect(score.segment).toBe('risky');
    expect(goal).toBe('schedule_call_or_handoff');
  });
});

describe('Brain Goal Manager (spec §8)', () => {
  it('price ask with missing inputs → give_price_range', () => {
    expect(core('нужен лендинг, сколько стоит?', 'price_question').goal).toBe('give_price_range');
  });

  it('a payment-ready lead with a known service → offer_payment_method (no brief)', () => {
    const profile = mergeLeadProfile(emptyLeadProfile(), { project: { serviceType: 'website' }, sales: { readiness: 'ready_to_start' } });
    expect(core('ок, куда оплатить?', 'payment_ready', profile).goal).toBe('offer_payment_method');
  });

  it('«дорого» → handle_objection', () => {
    expect(core('дороговато для меня', 'business_lead').goal).toBe('handle_objection');
  });

  it('explicit human request → schedule_call_or_handoff', () => {
    expect(core('можно с менеджером?', 'business_lead').goal).toBe('schedule_call_or_handoff');
  });
});
