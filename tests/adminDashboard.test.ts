import { describe, expect, it } from 'vitest';
import { getOverviewStats } from '../src/admin/adminDashboardRoutes';

function mockPrisma() {
  return {
    lead: {
      groupBy: async () => [
        { status: 'new', _count: { _all: 3 } },
        { status: 'paid', _count: { _all: 1 } },
      ],
      count: async () => 2,
    },
    payment: {
      aggregate: async () => ({ _sum: { amountRub: 5000 } }),
      count: async () => 1,
    },
    humanApproval: { count: async () => 4 },
    delayedJobLog: { count: async () => 0 },
  };
}

describe('getOverviewStats', () => {
  it('assembles overview stats and zero-fills every lead status', async () => {
    const stats = await getOverviewStats({ prisma: mockPrisma() });
    expect(stats.leadsByStatus.new).toBe(3);
    expect(stats.leadsByStatus.paid).toBe(1);
    expect(stats.leadsByStatus.qualifying).toBe(0);
    expect(stats.revenue.allTime).toBe(5000);
    expect(stats.pendingApprovals).toBe(4);
    expect(stats.needsAttention).toBe(2);
    expect(typeof stats.generatedAt).toBe('string');
  });
});
