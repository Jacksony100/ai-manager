import type { Brief } from '@prisma/client';
import { env } from '../../config/env';
import { prisma as defaultPrisma } from '../../db/prisma';
import { logger } from '../../utils/logger';
import { extractLeadSignals } from '../signals/signalExtractor';
import { buildProfilePromptBlock } from '../profile/profileSummary';
import type { LeadProfile } from '../profile/types';
import type { ClassificationResult } from '../classifier';
import type { Product } from '../offerEngine';
import type { HistoryMessage } from '../responseGenerator';
import { extractBrainSignals } from './signalExtractor';
import { buildBrainContext } from './brainContext';
import { buildDossier } from './leadDossier';
import { scoreLead } from './leadScoring';
import { chooseGoal } from './goalManager';
import { planStrategy } from './strategyPlanner';
import { composeReply, type ComposeReplyDeps } from './replyComposer';
import { critiqueReply } from './replyCritic2';
import type { BrainCriticResult, BrainPlan, DraftReply } from './brainTypes';

/**
 * Brain Runtime (spec §30). Single entry point: context → signals → dossier →
 * score → goal → strategy → compose → critic. Returns the internal plan, the
 * draft reply and the critic verdict; logs the decision to BotEvent so the admin
 * can see WHY the bot answered this way. Feature-flagged (BRAIN_ENABLED) upstream.
 */

export interface RunBrainInput {
  lead: { id: string; status: string; stage: string; username?: string | null };
  latestText: string;
  history: HistoryMessage[];
  classification: ClassificationResult;
  brief: Partial<Brief>;
  briefMissing: string[];
  offer?: Product | null;
  leadMemory?: string | null;
  profile: LeadProfile;
}

export interface RunBrainDeps {
  prisma?: typeof defaultPrisma;
  compose?: ComposeReplyDeps;
}

export interface RunBrainResult {
  plan: BrainPlan;
  draftReply: DraftReply;
  critic: BrainCriticResult;
  requiresApproval: boolean;
  text: string;
}

export async function runBrain(input: RunBrainInput, deps: RunBrainDeps = {}): Promise<RunBrainResult> {
  const prisma = deps.prisma ?? defaultPrisma;

  const mvpSignals = extractLeadSignals({
    text: input.latestText,
    intent: input.classification.intent,
    knownFields: input.profile.conversation.doNotRepeat,
  });
  const signals = extractBrainSignals({ text: input.latestText, intent: input.classification.intent, signals: mvpSignals });

  const context = buildBrainContext({
    leadId: input.lead.id,
    status: input.lead.status,
    stage: input.lead.stage,
    username: input.lead.username,
    latestText: input.latestText,
    history: input.history,
    briefExists: Boolean(input.brief && Object.keys(input.brief).length > 0),
    briefMissing: input.briefMissing,
    profile: input.profile,
  });

  const dossier = buildDossier({ profile: input.profile, signals });
  const score = scoreLead({ signals, dossier });
  const goal = chooseGoal({ stage: context.stage, signals, dossier, score });
  const plan = planStrategy({ context, signals, dossier, score, goal });

  const draftReply = await composeReply(
    {
      plan,
      latestText: input.latestText,
      history: input.history,
      classification: input.classification,
      brief: input.brief,
      offer: input.offer,
      leadMemory: input.leadMemory,
      profileBlock: buildProfilePromptBlock(input.profile),
    },
    deps.compose,
  );

  const critic = critiqueReply({ draft: draftReply, plan, dossier });
  const text = critic.repairedText ?? critic.safeText;

  if (env.BRAIN_LOG_DECISIONS) {
    await prisma.botEvent
      .create({
        data: {
          leadId: input.lead.id,
          type: 'brain.decision',
          payload: {
            planId: plan.planId,
            stageBefore: plan.stageBefore,
            stageAfter: plan.stageAfterSuggested,
            goal: plan.primaryGoal,
            nextAction: plan.nextBestAction.type,
            confidence: plan.nextBestAction.confidence,
            segment: score.segment,
            scores: { readiness: score.readiness, urgency: score.urgency, fit: score.fit, risk: score.risk },
            riskLevel: plan.safety.riskLevel,
            requiresApproval: critic.requiresApproval,
            criticIssues: critic.issues.map((i) => i.type),
            adminNotes: plan.adminNotes,
          } as any,
        },
      })
      .catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : error }, 'brain decision log failed'));
  }

  return { plan, draftReply, critic, requiresApproval: critic.requiresApproval, text };
}
