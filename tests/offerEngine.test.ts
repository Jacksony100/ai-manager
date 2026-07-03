import { describe, expect, it } from 'vitest';
import { selectOffer } from '../src/agent/offerEngine';

describe('offer engine', () => {
  it('selects audit when inputs are thin', () => {
    const selected = selectOffer({ brief: { task: 'сайт' } });

    expect(selected.humanNeeded).toBe(false);
    expect(selected.product?.code).toBe('audit_3000');
  });

  it('selects start product for payment-ready messages', () => {
    const selected = selectOffer({
      brief: { niche: 'услуги', task: 'CRM', budget: '20000' },
      latestText: 'давай ссылку на оплату',
      paymentReady: true,
    });

    expect(selected.product?.code).toBe('start_20000');
  });

  it('routes big budgets to human', () => {
    const selected = selectOffer({ latestText: 'бюджет 150000 руб', thresholdRub: 20000 });

    expect(selected.humanNeeded).toBe(true);
  });
});
