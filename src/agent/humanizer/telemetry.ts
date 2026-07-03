import { prisma as defaultPrisma } from '../../db/prisma';
import type { HumanizedSendPlan } from './types';

/**
 * Humanizer telemetry (spec §28). Privacy-safe: we log timings/counts/reasons to
 * BotEvent, NEVER the message text or any PII. Helps explain in tests/prod why
 * the bot paused, chunked, aborted or scheduled a follow-up. Best-effort.
 */

export type HumanizerEventType =
  | 'humanizer_plan'
  | 'humanizer_aborted'
  | 'humanizer_follow_up_scheduled'
  | 'humanizer_follow_up_sent'
  | 'humanizer_follow_up_skipped'
  | 'humanizer_read_receipt_failed';

export interface TelemetryDeps {
  prisma?: typeof defaultPrisma;
}

export async function recordHumanizerEvent(
  input: { leadId?: string | null; type: HumanizerEventType; payload?: Record<string, unknown> },
  deps: TelemetryDeps = {},
): Promise<void> {
  const prisma = deps.prisma ?? defaultPrisma;
  await prisma.botEvent
    .create({ data: { leadId: input.leadId ?? null, type: input.type, payload: (input.payload ?? {}) as any } })
    .catch(() => undefined);
}

/** Record a computed send plan (counts/delays only — no text). */
export async function recordHumanizerPlan(
  input: { leadId?: string | null; jobId?: string; plan: HumanizedSendPlan },
  deps: TelemetryDeps = {},
): Promise<void> {
  await recordHumanizerEvent(
    {
      leadId: input.leadId,
      type: 'humanizer_plan',
      payload: {
        jobId: input.jobId,
        scenario: input.plan.scenario,
        purpose: input.plan.purpose,
        chunks: input.plan.chunks.length,
        readDelayMs: input.plan.readDelayMs,
        totalVisibleDelayMs: input.plan.totalVisibleDelayMs,
        reason: input.plan.reason,
      },
    },
    deps,
  );
}
