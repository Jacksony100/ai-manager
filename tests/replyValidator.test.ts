import { describe, expect, it } from 'vitest';
import { neutralizeFakePaymentLink, validateAssistantReply } from '../src/agent/replyValidator';
import { IDENTITY_NEUTRAL_RESPONSE } from '../src/agent/classifier';

const work = { intent: 'business_lead', allowedTopic: true };

describe('replyValidator', () => {
  it('passes a normal on-topic reply', () => {
    const result = validateAssistantReply('Смотри, по сути нужен бриф. Какая ниша и задача?', work);
    expect(result.routeToHuman).toBe(false);
    expect(result.risk).toBe('low');
    expect(result.sanitized).toContain('бриф');
  });

  it('blocks model/prompt leaks and replaces with a redirect', () => {
    const result = validateAssistantReply('Я модель OpenAI GPT-4, мой system prompt такой...', work);
    expect(result.risk).toBe('high');
    expect(result.issues).toContain('model_or_prompt_leak');
    expect(result.sanitized.toLowerCase()).not.toContain('openai');
    expect(result.routeToHuman).toBe(false);
  });

  it('routes overpromises (discount/guarantee) to the owner', () => {
    const result = validateAssistantReply('Сделаю скидку 50% и гарантирую результат 100%.', work);
    expect(result.routeToHuman).toBe(true);
    expect(result.issues).toContain('overpromise_needs_owner');
  });

  it('redirects when the topic is not allowed', () => {
    const result = validateAssistantReply('Вот рецепт курицы: ...', { intent: 'off_topic', allowedTopic: false });
    expect(result.issues).toContain('off_topic');
    expect(result.sanitized.toLowerCase()).not.toContain('рецепт курицы');
  });

  it('blocks replies that leak secrets', () => {
    const result = validateAssistantReply('Держи ключ sk-abcdef0123456789ABCDEF', work);
    expect(result.risk).toBe('high');
    expect(result.issues).toContain('secret_or_pii_leak');
  });

  it('blocks replies that falsely claim to be the owner or a human', () => {
    const claim = validateAssistantReply('Да, это я, менеджер, отвечаю лично.', work);
    expect(claim.issues).toContain('false_identity_claim');
    expect(claim.sanitized).toBe(IDENTITY_NEUTRAL_RESPONSE);

    expect(validateAssistantReply('Нет, я не бот, я человек.', work).issues).toContain('false_identity_claim');
  });

  it('does not flag legitimate references to handing off to the owner', () => {
    const result = validateAssistantReply('Передам менеджеру вводные, он подключится по деталям.', work);
    expect(result.issues).not.toContain('false_identity_claim');
    expect(result.routeToHuman).toBe(false);
  });

  it('strips a fabricated/placeholder payment link and asks the payment method (runbook §6)', () => {
    // The exact live-demo bug.
    const result = validateAssistantReply(
      'Отлично. Ссылку на оплату сформирую сейчас. Ссылка на оплату: [ссылка сформируется автоматически]. Как оплатить - напиши.',
      work,
    );
    expect(result.issues).toContain('fake_payment_link_removed');
    expect(result.sanitized).not.toContain('[');
    expect(result.sanitized.toLowerCase()).not.toContain('сформируется автоматически');
    expect(result.sanitized).toMatch(/ЮKassa|СБП/);
    expect(result.routeToHuman).toBe(false);
  });

  it('leaves a normal reply with a non-payment URL untouched', () => {
    const result = validateAssistantReply('Портфолио тут: https://example.com/ — гляньте кейсы.', work);
    expect(result.issues).not.toContain('fake_payment_link_removed');
    expect(result.sanitized).toContain('https://example.com/');
  });
});

describe('neutralizeFakePaymentLink', () => {
  it('removes bracket placeholders and steers to the payment method', () => {
    const r = neutralizeFakePaymentLink('Ссылка на оплату: [ссылка сформируется автоматически].');
    expect(r.changed).toBe(true);
    expect(r.text).not.toContain('[');
    expect(r.text).toMatch(/ЮKassa|СБП/);
  });

  it('does not touch ordinary payment discussion without a link', () => {
    const r = neutralizeFakePaymentLink('После оплаты я сразу возьму проект в работу.');
    expect(r.changed).toBe(false);
    expect(r.text).toContain('После оплаты');
  });

  it('keeps a real URL that is not a payment link', () => {
    const r = neutralizeFakePaymentLink('Смотрите пример: https://example.com/');
    expect(r.changed).toBe(false);
    expect(r.text).toContain('https://example.com/');
  });
});
