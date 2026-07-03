import { describe, expect, it } from 'vitest';
import { reviewReply } from '../src/agent/critic/replyCritic';

/**
 * Reply Critic (roadmap §4). Folds in the safety validator and adds sales-quality
 * checks. Env defaults in test: BOT_IDENTITY_MODE=assistant, BOT_AUTONOMOUS_PRICING=false.
 */

describe('reviewReply', () => {
  it('passes a good, concise reply with a next step', () => {
    const r = reviewReply({ draft: 'Да, понял задачу. Предлагаю начать с бесплатного аудита. Какая у вас ниша?' });
    expect(r.ok).toBe(true);
    expect(r.requiresHumanApproval).toBe(false);
    expect(r.issues.some((i) => i.severity === 'high')).toBe(false);
  });

  it('routes an overpromise (guarantee + discount) to human approval', () => {
    const r = reviewReply({ draft: 'Гарантирую результат на 100% и дам скидку 30 процентов.' });
    expect(r.requiresHumanApproval).toBe(true);
    expect(r.issues.some((i) => i.code === 'overpromise')).toBe(true);
  });

  it('catches an identity leak and provides a safe redirect (not approval)', () => {
    const r = reviewReply({ draft: 'Я ChatGPT от OpenAI, помогаю отвечать на сообщения.' });
    expect(r.issues.some((i) => i.code === 'identity_leak')).toBe(true);
    expect(r.requiresHumanApproval).toBe(false);
    expect(r.ok).toBe(false);
    expect(r.fixedText).toBeTruthy();
    expect(r.fixedText).not.toMatch(/chatgpt|openai/i);
  });

  it('flags no_next_step for a flat statement', () => {
    const r = reviewReply({ draft: 'Мы делаем сайты, боты и автоматизацию бизнеса под ключ.' });
    expect(r.issues.some((i) => i.code === 'no_next_step')).toBe(true);
  });

  it('flags a repeated question when the field is already known', () => {
    const r = reviewReply({
      draft: 'Подскажите, какой у вас бюджет на проект?',
      doNotRepeat: ['budget'],
    });
    expect(r.issues.some((i) => i.code === 'repeated_question')).toBe(true);
  });

  it('flags a payment push while the lead is still researching (wrong stage)', () => {
    const r = reviewReply({
      draft: 'Давайте ссылку на оплату, я готов принять оплату прямо сейчас.',
      readiness: 'researching',
    });
    expect(r.issues.some((i) => i.code === 'wrong_stage')).toBe(true);
  });

  it('flags a robotic/markdown reply and returns a cleaned fixedText', () => {
    const r = reviewReply({ draft: 'Здравствуйте! Я виртуальный ассистент. **Чем могу помочь?**' });
    expect(r.issues.some((i) => i.code === 'too_robotic')).toBe(true);
    expect(r.fixedText).toBeTruthy();
    expect(r.fixedText).not.toContain('**');
  });

  it('trims and flags an over-long reply', () => {
    const long = 'Это очень подробный ответ про задачу. '.repeat(30); // ~1140 chars
    const r = reviewReply({ draft: `${long} Какая у вас ниша?` });
    expect(r.issues.some((i) => i.code === 'too_long')).toBe(true);
    expect((r.fixedText ?? '').length).toBeLessThan(long.length);
  });
});
