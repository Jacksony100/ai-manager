import { describe, expect, it } from 'vitest';
import {
  extractBriefFields,
  generateBriefSummary,
  getMissingFields,
  getNextBriefQuestion,
} from '../src/agent/briefEngine';

describe('brief engine', () => {
  it('extracts brief fields and asks the next missing question', () => {
    const brief = extractBriefFields([
      'У нас клиника, нужен сайт и CRM. Бюджет 10000 руб. Срок - за 2 недели. Проблема: заявки теряются.',
    ]);

    expect(brief.niche).toContain('клиник');
    expect(brief.task).toBeTruthy();
    expect(brief.budget).toContain('10000');
    expect(getMissingFields(brief)).toContain('desiredResult');
    expect(getNextBriefQuestion(brief)).toContain('результат');
  });

  it('generates a compact summary', () => {
    const summary = generateBriefSummary({
      niche: 'онлайн-школа',
      task: 'лендинг',
      budget: '30000 руб',
    });

    expect(summary).toContain('онлайн-школа');
    expect(summary).toContain('лендинг');
  });
});
