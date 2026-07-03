import { describe, expect, it, vi } from 'vitest';
import {
  recordUrgentAlert,
  listUrgentAlerts,
  acknowledgeUrgentAlert,
  resolveUrgentAlert,
  countOpenUrgent,
} from '../src/agent/urgentService';
import { UrgentSettingsSchema } from '../src/settings/settingsService';
import type { UrgencyResult } from '../src/agent/urgentDetector';

const settings = (over: Record<string, unknown> = {}) => UrgentSettingsSchema.parse(over);

const urgency = (over: Partial<UrgencyResult> = {}): UrgencyResult => ({
  urgent: true,
  severity: 'critical',
  trigger: 'complaint',
  reason: 'Жалоба',
  shouldPauseAutopilot: true,
  shouldNotifyAdmin: true,
  ...over,
});

function mockPrisma(existing: any = null) {
  const created: any[] = [];
  const updated: any[] = [];
  return {
    created,
    updated,
    urgentAlert: {
      findFirst: vi.fn(async () => existing),
      create: vi.fn(async ({ data }: any) => {
        const a = { id: `alert_${created.length + 1}`, ...data };
        created.push(a);
        return a;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const a = { id: where.id, ...(existing || {}), ...data };
        updated.push(a);
        return a;
      }),
      findMany: vi.fn(async () => [{ id: 'alert_1', status: 'open', severity: 'critical' }]),
      count: vi.fn(async () => 3),
    },
    botEvent: { create: vi.fn(async () => ({})) },
  };
}

describe('recordUrgentAlert (spec §12)', () => {
  it('creates a new alert, logs an event and notifies the admin', async () => {
    const prisma = mockPrisma(null);
    const notify = vi.fn(async () => true);
    const res = await recordUrgentAlert(
      { urgency: urgency(), settings: settings(), leadId: 'lead1', clientName: 'Иван', messagePreview: 'верните деньги' },
      { prisma, notify },
    );
    expect(res.created).toBe(true);
    expect(res.notified).toBe(true);
    expect(prisma.urgentAlert.create).toHaveBeenCalledOnce();
    expect(prisma.botEvent.create).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('de-duplicates an identical trigger within the window (no second push)', async () => {
    const existing = { id: 'old', trigger: 'complaint', severity: 'warning', status: 'open', createdAt: new Date() };
    const prisma = mockPrisma(existing);
    const notify = vi.fn(async () => true);
    const res = await recordUrgentAlert(
      { urgency: urgency({ severity: 'critical' }), settings: settings(), leadId: 'lead1', messagePreview: 'снова жалоба' },
      { prisma, notify },
    );
    expect(res.created).toBe(false);
    expect(res.notified).toBe(false);
    expect(prisma.urgentAlert.create).not.toHaveBeenCalled();
    expect(prisma.urgentAlert.update).toHaveBeenCalledOnce();
    // Severity is max-merged upward on dedup.
    expect(prisma.updated[0].severity).toBe('critical');
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not push to Telegram when the channel is off', async () => {
    const prisma = mockPrisma(null);
    const notify = vi.fn(async () => true);
    const res = await recordUrgentAlert(
      { urgency: urgency(), settings: settings({ urgentTelegramEnabled: false }), leadId: 'lead1' },
      { prisma, notify },
    );
    expect(res.created).toBe(true);
    expect(res.notified).toBe(false);
    expect(notify).not.toHaveBeenCalled();
    expect(prisma.created[0].notifiedAt).toBeNull();
  });

  it('respects the shouldNotifyAdmin gate from detection', async () => {
    const prisma = mockPrisma(null);
    const notify = vi.fn(async () => true);
    await recordUrgentAlert(
      { urgency: urgency({ severity: 'warning', shouldNotifyAdmin: false }), settings: settings(), leadId: 'lead1' },
      { prisma, notify },
    );
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('listUrgentAlerts / ack / resolve / count (spec §13)', () => {
  it('lists alerts', async () => {
    const prisma = mockPrisma();
    const alerts = await listUrgentAlerts({ status: 'open' }, { prisma });
    expect(alerts.length).toBe(1);
    expect(prisma.urgentAlert.findMany).toHaveBeenCalledOnce();
  });

  it('acknowledges an alert', async () => {
    const prisma = mockPrisma();
    const a = await acknowledgeUrgentAlert('alert_1', { prisma });
    expect(a.status).toBe('acknowledged');
    expect(a.acknowledgedAt).toBeInstanceOf(Date);
  });

  it('resolves an alert', async () => {
    const prisma = mockPrisma();
    const a = await resolveUrgentAlert('alert_1', { prisma });
    expect(a.status).toBe('resolved');
    expect(a.resolvedAt).toBeInstanceOf(Date);
  });

  it('counts open urgent/critical alerts', async () => {
    const prisma = mockPrisma();
    expect(await countOpenUrgent({ prisma })).toBe(3);
  });
});
