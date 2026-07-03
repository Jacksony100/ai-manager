import { describe, expect, it } from 'vitest';
import { buildDeterministicLeadMemory } from '../src/agent/leadMemoryService';

describe('buildDeterministicLeadMemory', () => {
  it('compiles factual lines from the brief + status + name', () => {
    const memory = buildDeterministicLeadMemory({
      brief: { niche: 'психолог', budget: '60к', task: 'лендинг' },
      status: 'qualifying',
      clientName: 'Иван',
    });
    expect(memory).toContain('- клиент: Иван');
    expect(memory).toContain('- ниша: психолог');
    expect(memory).toContain('- задача: лендинг');
    expect(memory).toContain('- бюджет: 60к');
    expect(memory).toContain('- этап: квалификация');
  });

  it('ignores empty/blank brief fields', () => {
    const memory = buildDeterministicLeadMemory({
      brief: { niche: '  ', task: 'CRM' },
      status: null,
    });
    expect(memory).toBe('- задача: CRM');
  });

  it('returns an empty string when there is nothing to remember', () => {
    expect(buildDeterministicLeadMemory({ brief: {}, status: null })).toBe('');
    expect(buildDeterministicLeadMemory({})).toBe('');
  });

  it('falls back to the raw status when unknown', () => {
    expect(buildDeterministicLeadMemory({ status: 'weird_status' })).toBe('- этап: weird_status');
  });
});
