import { describe, expect, it } from 'vitest';
import { detectTags, inferDealStage, inferIntent } from '../src/ingestion/tagging';

describe('tagging', () => {
  it('detects price and website tags', () => {
    const tags = detectTags('сколько стоит лендинг?', 'смотри, по сайту зависит от структуры');
    expect(tags).toContain('price_question');
    expect(tags).toContain('website');
  });

  it('detects objection and payment tags', () => {
    expect(detectTags('это дорого, можно дешевле?', 'давай разберём объём')).toContain('objection_expensive');
    expect(detectTags('давай счёт на оплату', 'скину ссылку на оплату')).toContain('payment');
  });

  it('infers intent and deal stage from tags', () => {
    expect(inferIntent(['payment'])).toBe('payment_ready');
    expect(inferIntent(['price_question'])).toBe('price_question');
    expect(inferIntent([])).toBe('business_lead');
    expect(inferDealStage(['objection_expensive'])).toBe('objection');
    expect(inferDealStage(['lead_intro'])).toBe('intro');
  });
});
