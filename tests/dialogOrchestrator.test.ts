import { describe, expect, it } from 'vitest';
import { buildDialogActionPlan } from '../src/agent/orchestrator/dialogOrchestrator';
import { primaryAction } from '../src/agent/orchestrator/actionPlan';
import { extractLeadSignals } from '../src/agent/signals/signalExtractor';
import { emptyLeadProfile } from '../src/agent/profile/types';
import { mergeLeadProfile } from '../src/agent/profile/profileMerge';
import { extractProfilePatch } from '../src/agent/profile/profileExtractor';

function planFor(text: string, intent: string, over: { isNewLead?: boolean } = {}) {
  const signals = extractLeadSignals({ text, intent });
  const profile = mergeLeadProfile(emptyLeadProfile(), extractProfilePatch({ text, signals, intent }));
  return buildDialogActionPlan({ leadId: 'lead_1', intent, profile, signals, isNewLead: over.isNewLead });
}

function types(plan: ReturnType<typeof buildDialogActionPlan>) {
  return plan.actions.map((a) => a.type);
}

describe('buildDialogActionPlan (roadmap §1)', () => {
  it('a bare price ask with missing inputs → qualify + draft estimate', () => {
    const plan = planFor('нужен сайт, сколько стоит?', 'price_question', { isNewLead: true });
    expect(plan.stage).toBe('qualification');
    expect(types(plan)).toEqual(expect.arrayContaining(['acknowledge', 'ask_qualification_questions', 'draft_estimate', 'schedule_follow_up']));
    expect(plan.humanizer.scenario).toBe('normal');
    expect(plan.safety.requiresHumanApproval).toBe(false);
  });

  it('a payment request → send_payment_link, payment scenario, no chunking', () => {
    const plan = planFor('давайте ссылку на оплату', 'payment_ready');
    expect(plan.stage).toBe('payment_offer');
    expect(types(plan)).toContain('send_payment_link');
    expect(plan.humanizer.scenario).toBe('payment');
    expect(plan.humanizer.shouldChunk).toBe(false);
    expect(primaryAction(plan)?.type).toBe('send_payment_link');
  });

  it('a legal/contract ask → handoff + requires approval', () => {
    const plan = planFor('пришлите договор и NDA на подпись', 'business_lead');
    expect(plan.stage).toBe('handoff');
    expect(plan.safety.requiresHumanApproval).toBe(true);
    expect(primaryAction(plan)?.type).toBe('handoff_to_human');
    expect(plan.humanizer.scenario).toBe('handoff');
  });

  it('an objection → handle_objection with the objection payload', () => {
    const plan = planFor('дороговато, я подумаю', 'business_lead');
    const objection = plan.actions.find((a) => a.type === 'handle_objection');
    expect(objection).toBeTruthy();
    expect((objection?.payload?.objections as string[]) ?? []).toContain('expensive');
  });

  it('a cases request → show_relevant_cases; a complex multi-service ask → complex scenario', () => {
    expect(types(planFor('покажите ваши работы', 'portfolio_request'))).toContain('show_relevant_cases');
    expect(planFor('нужен интернет-магазин с CRM и интеграцией оплаты под ключ', 'business_lead').humanizer.scenario).toBe('complex');
  });

  it('always schedules a follow-up (lowest priority)', () => {
    const plan = planFor('привет, интересует сайт', 'business_lead');
    expect(types(plan)).toContain('schedule_follow_up');
    expect(plan.actions.find((a) => a.type === 'schedule_follow_up')?.priority).toBe(9);
  });
});
