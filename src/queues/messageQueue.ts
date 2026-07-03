import { randomUUID } from 'node:crypto';
import { Queue, type ConnectionOptions, type Job } from 'bullmq';
import { DelayedJobStatus } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { createRedisConnection } from './redis';
import type { DelayBucket } from '../agent/delayPlanner';
import {
  buildHumanizerConfig,
  planQueueTiming,
  scenarioFromInput,
  shouldDebounceExistingJob,
  type HumanizerScenario,
  type OutboundPurpose,
} from '../agent/humanizer';
import { getAiSettings } from '../settings/settingsService';
import type { ClassificationResult } from '../agent/classifier';

export const OUTBOUND_QUEUE_NAME = 'outbound-messages';

/**
 * Build a BullMQ custom job id. BullMQ forbids ':' in custom ids (it is the
 * Redis key separator and raises "Custom Id cannot contain :"), so components
 * are joined with '_' and any stray ':' is stripped. Uniqueness comes from
 * `uniqueSuffix`; per-chat dedup is handled by debouncePendingJobs (matches
 * chatId + businessConnectionId + purpose policy), not by parsing this id.
 */
export function buildOutboundJobId(
  businessConnectionId: string,
  chatId: string,
  uniqueSuffix: string,
): string {
  return `outbound_${businessConnectionId}_${chatId}_${uniqueSuffix}`.replace(/:/g, '_');
}

export interface OutboundJobData {
  kind: 'fixed' | 'generate' | 'payment';
  // Humanizer routing (spec §11.3, §12). purpose drives the burst-debounce policy
  // and follow-up handling; scenario drives the pacing profile.
  purpose?: OutboundPurpose;
  scenario?: HumanizerScenario;
  leadId: string;
  chatId: string;
  businessConnectionId: string;
  delayBucket: DelayBucket;
  text?: string;
  replyToMessageId?: number;
  classification?: ClassificationResult;
  // ConversationMessage.id of the user message this job answers. Used to make
  // the BullMQ jobId unique per message and as diagnostic context; the actual
  // stale-reply guard in the worker keys off whether a NEWER outbound job is
  // queued for the chat (see isJobSuperseded).
  latestUserMessageId?: string;
  // Telegram message ids of the client burst this reply answers (diagnostics).
  sourceMessageIds?: string[];
  // Burst size in the last minute — feeds the quiet-window planning (spec §9.3).
  recentInboundCount?: number;
  // Explicit delay override (follow-up / brief ack / brief analysis) that bypasses
  // the scenario-based queue planner (spec §24.1).
  customDelayMs?: number;
  // For follow-up jobs: the moment the follow-up was armed. A newer client message
  // after this makes the follow-up stale (spec §20.4).
  followUpAnchorAt?: string;
  generatedAt: string;
}

let queue: Queue<OutboundJobData> | undefined;

export function getOutboundQueue(): Queue<OutboundJobData> {
  if (!queue) {
    queue = new Queue<OutboundJobData>(OUTBOUND_QUEUE_NAME, {
      connection: createRedisConnection() as unknown as ConnectionOptions,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    });
  }
  return queue;
}

async function removeJob(job: Job<OutboundJobData> | undefined): Promise<void> {
  if (!job) return;
  try {
    await job.remove();
    await prisma.delayedJobLog.updateMany({
      where: { jobId: job.id },
      data: { status: DelayedJobStatus.canceled },
    });
  } catch {
    // It is fine if BullMQ already moved the job.
  }
}

/**
 * Cancel pending jobs the incoming one supersedes (spec §11). Purpose-aware: a
 * new reply cancels a pending reminder; a follow-up never cancels a real reply;
 * a payment link / brief analysis is protected from cancellation.
 */
async function debouncePendingJobs(queueInstance: Queue<OutboundJobData>, data: OutboundJobData): Promise<void> {
  const jobs = await queueInstance.getJobs(['delayed', 'waiting', 'prioritized'], 0, 200);
  await Promise.all(
    jobs.filter((job) => shouldDebounceExistingJob(job.data, data)).map(removeJob),
  );
}

/**
 * Explicitly cancel pending follow-up jobs for a chat (spec §20.4). Called from
 * the inbound path so a new client message drops a reminder even when the turn
 * schedules nothing (gated / duplicate / spam).
 */
export async function cancelPendingFollowUps(
  chatId: string,
  businessConnectionId: string,
): Promise<number> {
  const queueInstance = getOutboundQueue();
  const jobs = await queueInstance.getJobs(['delayed', 'waiting', 'prioritized'], 0, 500);
  const stale = jobs.filter(
    (job) =>
      job.data.chatId === chatId &&
      job.data.businessConnectionId === businessConnectionId &&
      job.data.purpose === 'follow_up',
  );
  await Promise.all(stale.map(removeJob));
  return stale.length;
}

export async function scheduleOutboundMessage(
  input: Omit<OutboundJobData, 'generatedAt'>,
): Promise<string | undefined> {
  if (!input.businessConnectionId) {
    throw new Error('Refusing to schedule account reply without business_connection_id');
  }

  const queueInstance = getOutboundQueue();
  const aiSettings = await getAiSettings().catch(() => null);
  const config = buildHumanizerConfig(aiSettings);

  const scenario =
    input.scenario ??
    scenarioFromInput({
      kind: input.kind,
      purpose: input.purpose,
      delayBucket: input.delayBucket,
      classificationIntent: input.classification?.intent,
      text: input.text,
    });
  const purpose: OutboundPurpose =
    input.purpose ?? (input.kind === 'payment' ? 'payment' : input.kind === 'fixed' ? 'fixed_reply' : 'reply');

  // Humanizer timing (spec §9, §24). A follow-up / brief job carries an explicit
  // customDelayMs; everything else uses the scenario-based "read + think + quiet"
  // planner. The typing + chunk pauses are replayed later in the worker.
  const timing = planQueueTiming({
    scenario,
    config,
    answerSpeedMode: aiSettings?.answerSpeedMode,
    text: input.text,
    recentInboundCount: input.recentInboundCount,
  });
  const delayMs = input.customDelayMs ?? timing.totalDelayMs;

  const payload: OutboundJobData = {
    ...input,
    scenario,
    purpose,
    generatedAt: new Date().toISOString(),
  };

  await debouncePendingJobs(queueInstance, payload);

  // Unique jobId per scheduling (colon-free — see buildOutboundJobId). A
  // deterministic per-chat id is a trap here: with `removeOnComplete` keeping
  // completed jobs, BullMQ treats a re-added existing id as a no-op, so the
  // SECOND reply in a chat would silently never enqueue — and DelayedJobLog
  // updateMany-by-jobId would rewrite every historical row for the chat.
  // The purpose prefix keeps a follow-up and a reply for the same message distinct.
  const uniqueSuffix = `${purpose}_${input.latestUserMessageId ?? randomUUID()}`;
  const job = await queueInstance.add('send', payload, {
    delay: delayMs,
    jobId: buildOutboundJobId(input.businessConnectionId, input.chatId, uniqueSuffix),
  });

  await prisma.delayedJobLog.create({
    data: {
      leadId: input.leadId,
      queueName: OUTBOUND_QUEUE_NAME,
      jobId: job.id,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      delayMs,
      scheduledFor: new Date(Date.now() + delayMs),
      status: DelayedJobStatus.scheduled,
      payload: payload as any,
    },
  });

  // Observability (spec §28): timing/scenario/purpose visible in the logs and on
  // DelayedJobLog.payload for every outbound job (no message text logged).
  logger.debug(
    {
      jobId: job.id,
      chatId: input.chatId,
      scenario,
      purpose,
      delayBucket: input.delayBucket,
      delayMs,
      queueDelayMs: timing.queueDelayMs,
      quietWindowMs: timing.quietWindowMs,
      custom: input.customDelayMs != null,
    },
    'humanizer_schedule',
  );

  return job.id;
}
