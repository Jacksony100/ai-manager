import { LeadStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { canAutoreply } from '../src/agent/policy';

describe('policy', () => {
  it('blocks autonomous replies without business_connection_id', () => {
    const result = canAutoreply({ chatType: 'private', businessConnectionId: null });

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('missing_business_connection_id');
  });

  it('blocks human takeover leads', () => {
    const result = canAutoreply({
      chatType: 'private',
      businessConnectionId: 'biz_1',
      leadStatus: LeadStatus.human_takeover,
    });

    expect(result.allowed).toBe(false);
  });
});
