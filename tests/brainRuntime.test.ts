import { describe, expect, it } from 'vitest';
import { runBrain } from '../src/agent/brain/brainRuntime';
import { emptyLeadProfile, type LeadProfile } from '../src/agent/profile/types';
import { mergeLeadProfile } from '../src/agent/profile/profileMerge';
import type { ClassificationResult } from '../src/agent/classifier';

const RANGE_REPLY = 'Да, понял. По цене корректно дать вилку: от простого посадочника до версии с заявками. Есть уже фото и тексты?';

function classification(intent: string): ClassificationResult {
  return { intent: intent as any, confidence: 0.9, allowedTopic: true, shouldReply: true, requiresApproval: false, reason: 'test', suggestedDelayBucket: 'normal' };
}

async function run(text: string, intent: string, opts: { profile?: LeadProfile; generated?: string; stage?: string } = {}) {
  const events: any[] = [];
  const prisma = { botEvent: { create: async ({ data }: any) => events.push(data) } } as any;
  const result = await runBrain(
    {
      lead: { id: 'lead_1', status: 'qualifying', stage: opts.stage ?? 'greeting', username: 'ivan' },
      latestText: text,
      history: [],
      classification: classification(intent),
      brief: {},
      briefMissing: ['budget', 'deadline'],
      offer: null,
      leadMemory: null,
      profile: opts.profile ?? emptyLeadProfile(),
    },
    { prisma, compose: { generate: async () => opts.generated ?? RANGE_REPLY } },
  );
  return { result, events };
}

describe('runBrain (spec §30) — scenario lab', () => {
  it('hot_price_lead: plans give_price_range, replies, logs a decision', async () => {
    const { result, events } = await run('нужен лендинг, сколько стоит?', 'price_question');
    expect(result.plan.primaryGoal).toBe('give_price_range');
    expect(result.plan.humanizerHints.scenario).toBe('normal');
    expect(result.text.length).toBeGreaterThan(10);
    expect(result.requiresApproval).toBe(false);
    expect(events.some((e) => e.type === 'brain.decision')).toBe(true);
  });

  it('ready_to_pay: offers a payment method, no brief, no approval', async () => {
    const profile = mergeLeadProfile(emptyLeadProfile(), { project: { serviceType: 'website' }, sales: { readiness: 'ready_to_start' } });
    const { result } = await run('ок, куда оплатить?', 'payment_ready', {
      profile,
      stage: 'payment_offer',
      generated: 'Да, можем двигаться. Как удобнее оплатить: ссылкой ЮKassa или переводом по СБП?',
    });
    expect(result.plan.primaryGoal).toBe('offer_payment_method');
    expect(result.requiresApproval).toBe(false);
  });

  it('price_objection: plans handle_objection', async () => {
    const { result } = await run('дороговато для меня', 'business_lead', {
      generated: 'Понимаю. Можно в 2 этапа: сначала MVP, потом доработки. Разложить два варианта?',
    });
    expect(result.plan.primaryGoal).toBe('handle_objection');
  });

  it('asks_human: requires approval (handoff)', async () => {
    const { result } = await run('можно с менеджером обсудить?', 'business_lead', {
      generated: 'Да, тут лучше подключить менеджера лично. Передам ему кратко: задача и что обсудили.',
    });
    expect(result.plan.primaryGoal).toBe('schedule_call_or_handoff');
    expect(result.requiresApproval).toBe(true);
  });

  it('hallucinated price is caught → requires approval (never sent as-is)', async () => {
    const { result } = await run('нужен лендинг, сколько стоит?', 'price_question', {
      generated: 'Это будет стоить ровно 80 000 рублей под ключ.',
    });
    expect(result.requiresApproval).toBe(true);
    expect(result.critic.issues.some((i) => i.type === 'hallucinated_price')).toBe(true);
  });
});
