import { describe, expect, it } from 'vitest';
import { buildBriefDossierMarkdown } from '../src/agent/brief/briefDossier';
import { extractProjectBrief } from '../src/agent/brief/briefExtraction';
import { FILLED_BRIEF_TEXT } from './helpers/makeDocx';

describe('briefDossier (spec §1.7)', () => {
  const { brief } = extractProjectBrief(FILLED_BRIEF_TEXT);

  it('builds an internal manager doc with the key blocks', () => {
    const md = buildBriefDossierMarkdown(brief, {
      recommendedService: 'Интернет-магазин под ключ',
      estimateRange: 'от 200 000 до 350 000 ₽',
      humanReviewRequired: true,
    });
    expect(md).toContain('Проект по брифу');
    expect(md).toContain('Что нужно сделать');
    expect(md).toContain('Интернет-магазин');
    expect(md).toContain('Рекомендуемая услуга');
    expect(md).toContain('Предварительная вилка');
    // Never auto-promises a final price.
    expect(md).toMatch(/Не финальная цена/i);
    expect(md).toMatch(/ручная проверка/i);
  });

  it('marks a thin brief as preliminary understanding', () => {
    const thin = extractProjectBrief('3.1. Что нужно?\nCRM').brief;
    const md = buildBriefDossierMarkdown(thin);
    expect(md).toMatch(/предварительное понимание/i);
  });
});
