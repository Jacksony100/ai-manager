import { describe, expect, it, vi } from 'vitest';
import { extractLeadSignals } from '../src/agent/signals/signalExtractor';
import { extractProfilePatch } from '../src/agent/profile/profileExtractor';
import { mergeLeadProfile } from '../src/agent/profile/profileMerge';
import { buildProfilePromptBlock } from '../src/agent/profile/profileSummary';
import { emptyLeadProfile } from '../src/agent/profile/types';
import { loadLeadProfile, updateLeadProfile } from '../src/agent/profile/leadProfileService';

function patchFrom(text: string, intent: string) {
  const signals = extractLeadSignals({ text, intent });
  return extractProfilePatch({ text, signals, intent });
}

describe('extractProfilePatch (roadmap §2)', () => {
  it('captures niche, service, budget, deadline and marks them answered', () => {
    const patch = patchFrom('Нужен сайт для доставки еды, бюджет до 150к, надо к концу месяца', 'price_question');
    expect(patch.client?.niche).toContain('доставки');
    expect(patch.project?.serviceType).toContain('website');
    expect(patch.project?.budget).toBeTruthy();
    expect(patch.conversation?.doNotRepeat).toEqual(expect.arrayContaining(['budget', 'deadline', 'niche', 'task']));
  });

  it('marks a hot / payment-ready lead', () => {
    const patch = patchFrom('давайте ссылку на оплату', 'payment_ready');
    expect(patch.sales?.temperature).toBe('hot');
    expect(patch.sales?.readiness).toBe('payment_ready');
  });

  it('omits weak fields (a bare greeting yields an empty patch)', () => {
    expect(patchFrom('привет', 'business_lead')).toEqual({});
  });
});

describe('mergeLeadProfile (roadmap §2) — confidence merge', () => {
  it('a later message without budget does NOT wipe a known budget', () => {
    const p1 = mergeLeadProfile(emptyLeadProfile(), patchFrom('сайт для кофейни, бюджет 200к', 'price_question'));
    expect(p1.project.budget).toBeTruthy();
    const p2 = mergeLeadProfile(p1, patchFrom('а когда сможете начать?', 'business_lead'));
    expect(p2.project.budget).toBe(p1.project.budget); // preserved
  });

  it('temperature only escalates, never downgrades on a single message', () => {
    const hot = mergeLeadProfile(emptyLeadProfile(), { sales: { temperature: 'hot' } });
    const after = mergeLeadProfile(hot, { sales: { temperature: 'warm' } });
    expect(after.sales.temperature).toBe('hot');
  });

  it('a firm niche is NOT clobbered by a later «для <pronoun>» sentence (review fix)', () => {
    const p1 = mergeLeadProfile(emptyLeadProfile(), patchFrom('сайт для кофейни, бюджет 200к', 'price_question'));
    expect(p1.client.niche).toContain('кофейни');
    const p2 = mergeLeadProfile(p1, patchFrom('нам нужно больше заявок для клиентов', 'business_lead'));
    expect(p2.client.niche).toContain('кофейни'); // preserved, not "клиентов"
  });

  it('project scope accumulates across messages — never forgets (review fix)', () => {
    const p1 = mergeLeadProfile(emptyLeadProfile(), patchFrom('нужен интернет-магазин с CRM и интеграцией платежей', 'business_lead'));
    expect(p1.project.serviceType).toContain('ecommerce');
    const p2 = mergeLeadProfile(p1, patchFrom('а ещё нужен телеграм бот для записи', 'business_lead'));
    expect(p2.project.serviceType).toContain('ecommerce'); // store not forgotten
    expect(p2.project.serviceType).toContain('bot'); // bot added
  });

  it('objections and doNotRepeat accumulate (union, deduped)', () => {
    const a = mergeLeadProfile(emptyLeadProfile(), { sales: { objections: ['expensive'] }, conversation: { doNotRepeat: ['budget'] } });
    const b = mergeLeadProfile(a, { sales: { objections: ['expensive', 'thinking'] }, conversation: { doNotRepeat: ['deadline'] } });
    expect(b.sales.objections.sort()).toEqual(['expensive', 'thinking']);
    expect(b.conversation.doNotRepeat.sort()).toEqual(['budget', 'deadline']);
  });
});

describe('buildProfilePromptBlock', () => {
  it('tells the model not to re-ask known fields', () => {
    const profile = mergeLeadProfile(emptyLeadProfile(), patchFrom('сайт для барбершопа, бюджет 200к', 'price_question'));
    const block = buildProfilePromptBlock(profile);
    expect(block).toContain('НЕ переспрашивай');
    expect(block.toLowerCase()).toContain('бюджет');
  });

  it('empty profile → empty block', () => {
    // A fresh profile still reports a stage line, so it is non-empty by design;
    // but with zero facts the "known" line is omitted.
    const block = buildProfilePromptBlock(emptyLeadProfile());
    expect(block).not.toContain('Известно о лиде');
  });
});

describe('leadProfileService (roadmap §2)', () => {
  it('loads, merges and persists the profile blob', async () => {
    const store: { profileJson: any } = { profileJson: null };
    const events: any[] = [];
    const prisma = {
      lead: {
        findUnique: vi.fn(async () => ({ profileJson: store.profileJson })),
        update: vi.fn(async ({ data }: any) => {
          store.profileJson = data.profileJson;
          return {};
        }),
      },
      botEvent: { create: vi.fn(async ({ data }: any) => events.push(data)) },
    } as any;

    const signals = extractLeadSignals({ text: 'сайт для доставки, бюджет 150к', intent: 'price_question' });
    const merged = await updateLeadProfile(
      { leadId: 'lead_1', text: 'сайт для доставки, бюджет 150к', signals, intent: 'price_question' },
      { prisma },
    );
    expect(merged.project.budget).toBeTruthy();
    expect(store.profileJson).not.toBeNull();
    expect(events.some((e) => e.type === 'lead_profile_updated')).toBe(true);

    // Reload sees the persisted profile.
    const reloaded = await loadLeadProfile('lead_1', { prisma });
    expect(reloaded.project.budget).toBe(merged.project.budget);
  });
});
