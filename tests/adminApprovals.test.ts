import { describe, expect, it, vi } from 'vitest';
import { approveApproval, rejectApproval } from '../src/admin/adminRoutes';

/**
 * P0.3 acceptance: two concurrent approves send the client exactly one
 * message; approved/rejected approvals are never re-sent.
 */

function makeApprovalPrisma(initial: { id: string; status: string; leadId: string; proposedResponse: string | null }) {
  const approval = { ...initial };
  return {
    approval,
    humanApproval: {
      // Conditional claim semantics: matches only while status is pending.
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (approval.id !== where.id || approval.status !== where.status) return { count: 0 };
        Object.assign(approval, data);
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: any) => (approval.id === where.id ? approval : null)),
    },
  };
}

describe('approveApproval', () => {
  it('approves a pending approval and sends the draft once', async () => {
    const prisma = makeApprovalPrisma({
      id: 'a1',
      status: 'pending',
      leadId: 'lead_1',
      proposedResponse: 'Черновик ответа',
    });
    const send = vi.fn(async () => ({}));

    const result = await approveApproval('a1', { prisma, send });

    expect(result).toEqual({ ok: true });
    expect(prisma.approval.status).toBe('approved');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('lead_1', 'Черновик ответа');
  });

  it('two CONCURRENT approves send exactly one message', async () => {
    const prisma = makeApprovalPrisma({
      id: 'a1',
      status: 'pending',
      leadId: 'lead_1',
      proposedResponse: 'Черновик',
    });
    const send = vi.fn(async () => ({}));

    const [first, second] = await Promise.all([
      approveApproval('a1', { prisma, send }),
      approveApproval('a1', { prisma, send }),
    ]);

    const winners = [first, second].filter((r) => r.ok && !('alreadyProcessed' in r && r.alreadyProcessed));
    const losers = [first, second].filter((r) => r.ok && 'alreadyProcessed' in r && r.alreadyProcessed);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not re-send an already approved approval', async () => {
    const prisma = makeApprovalPrisma({
      id: 'a1',
      status: 'approved',
      leadId: 'lead_1',
      proposedResponse: 'Черновик',
    });
    const send = vi.fn(async () => ({}));

    const result = await approveApproval('a1', { prisma, send });

    expect(result).toEqual({ ok: true, alreadyProcessed: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('does not send a rejected approval', async () => {
    const prisma = makeApprovalPrisma({
      id: 'a1',
      status: 'rejected',
      leadId: 'lead_1',
      proposedResponse: 'Черновик',
    });
    const send = vi.fn(async () => ({}));

    const result = await approveApproval('a1', { prisma, send });

    expect(result).toEqual({ ok: true, alreadyProcessed: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('returns notFound for an unknown id', async () => {
    const prisma = makeApprovalPrisma({
      id: 'other',
      status: 'pending',
      leadId: 'lead_1',
      proposedResponse: null,
    });
    const result = await approveApproval('missing', { prisma, send: vi.fn() });
    expect(result).toEqual({ ok: false, notFound: true });
  });
});

describe('rejectApproval', () => {
  it('rejects a pending approval', async () => {
    const prisma = makeApprovalPrisma({
      id: 'a1',
      status: 'pending',
      leadId: 'lead_1',
      proposedResponse: 'Черновик',
    });
    const result = await rejectApproval('a1', { prisma });
    expect(result).toEqual({ ok: true });
    expect(prisma.approval.status).toBe('rejected');
  });

  it('cannot flip an already approved approval', async () => {
    const prisma = makeApprovalPrisma({
      id: 'a1',
      status: 'approved',
      leadId: 'lead_1',
      proposedResponse: 'Черновик',
    });
    const result = await rejectApproval('a1', { prisma });
    expect(result).toEqual({ ok: true, alreadyProcessed: true });
    expect(prisma.approval.status).toBe('approved');
  });
});
