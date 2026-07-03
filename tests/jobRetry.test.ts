import { describe, expect, it, vi } from 'vitest';
import { retryFailedJob } from '../src/admin/adminDashboardRoutes';

describe('retryFailedJob (manual DLQ retry)', () => {
  it('retries an existing failed job', async () => {
    const retry = vi.fn(async () => undefined);
    const queue = { getJob: vi.fn(async () => ({ retry })) };
    const result = await retryFailedJob('job_1', { queue });
    expect(result).toEqual({ ok: true });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('reports notFound for an unknown job id', async () => {
    const queue = { getJob: vi.fn(async () => null) };
    const result = await retryFailedJob('missing', { queue });
    expect(result).toEqual({ ok: false, notFound: true });
  });

  it('surfaces a BullMQ state error instead of throwing', async () => {
    const queue = {
      getJob: vi.fn(async () => ({
        retry: vi.fn(async () => {
          throw new Error('Job is not in the failed state');
        }),
      })),
    };
    const result = await retryFailedJob('job_2', { queue });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('failed state');
  });
});
