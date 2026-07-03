import type { DelayBucket } from '../delayPlanner';

/**
 * Humanizer 2.0 types (spec humanizer_full_module §6). One place defines
 * the vocabulary the whole "живое поведение" layer shares: modes, scenarios,
 * outbound purposes, the timing config, the per-job meta and the concrete send
 * plan the worker replays on the wire.
 */

export type HumanizerMode = 'off' | 'fast' | 'balanced' | 'deep' | 'custom';

export type HumanizerScenario =
  | 'greeting'
  | 'qualification'
  | 'normal_reply'
  | 'complex_project'
  | 'brief_suggest'
  | 'brief_docx_ack'
  | 'brief_docx_analysis'
  | 'portfolio'
  | 'offtopic'
  | 'payment'
  | 'payment_transfer'
  | 'handoff'
  | 'follow_up'
  | 'identity_sensitive';

export type OutboundPurpose =
  | 'reply'
  | 'fixed_reply'
  | 'payment'
  | 'brief_ack'
  | 'brief_analysis'
  | 'follow_up'
  | 'handoff'
  | 'system_notice';

export interface HumanizerTimingRange {
  minMs: number;
  maxMs: number;
}

export interface HumanizerConfig {
  enabled: boolean;
  mode: HumanizerMode;

  quietWindowMinMs: number;
  quietWindowMaxMs: number;
  burstWindowMs: number;

  readReceiptsEnabled: boolean;
  readDelayMinMs: number;
  readDelayMaxMs: number;

  typingEnabled: boolean;
  typingPulseMs: number;
  typingMinMs: number;
  typingMaxMs: number;

  chunkingEnabled: boolean;
  maxChunks: number;
  maxChunkLength: number;
  interChunkMinMs: number;
  interChunkMaxMs: number;

  briefAckMinMs: number;
  briefAckMaxMs: number;
  briefAnalysisMinMs: number;
  briefAnalysisMaxMs: number;

  followUpEnabled: boolean;
  followUpDelayMinutes: number;
  followUpMaxPerLead: number;

  nightSlowdownEnabled: boolean;
  timezone: string;

  // Custom-mode queue bounds (from AiManagerSettings min/max answer delay). Only
  // used when the effective mode is `custom`.
  customMinMs: number;
  customMaxMs: number;
}

export interface HumanizerJobMeta {
  purpose: OutboundPurpose;
  scenario: HumanizerScenario;
  sourceMessageIds: string[];
  burstStartedAt?: string;
  quietWindowMs?: number;
  generatedAt: string;
  followUpAnchorAt?: string;
}

export interface HumanizedChunk {
  text: string;
  typingDelayMs: number;
  pauseAfterMs: number;
  replyToMessageId?: number;
}

export interface HumanizedSendPlan {
  scenario: HumanizerScenario;
  purpose: OutboundPurpose;
  readDelayMs: number;
  chunks: HumanizedChunk[];
  totalVisibleDelayMs: number;
  reason: string;
}

export interface HumanizerContext {
  leadId: string;
  chatId: string;
  businessConnectionId: string;
  delayBucket: DelayBucket;
  scenario: HumanizerScenario;
  purpose: OutboundPurpose;
  text: string;
  replyToMessageId?: number;
  generatedAt: string;
  latestUserMessageTelegramId?: number;
  answerSpeedMode?: 'instant' | 'fast' | 'human_like' | 'custom';
  typingIndicatorEnabled?: boolean;
  messageChunkingEnabled?: boolean;
  maxChunkLength?: number;
}

/**
 * Purposes that must never be silently dropped by burst-debounce or the
 * stale-guard: a payment link the client is waiting for, and an already-parsed
 * brief analysis. A new client message during their wait does NOT cancel them —
 * losing them looks broken and the superseding reply cannot reproduce the parsed
 * DOCX разбор (it has no access to briefRequest.parsedJson). Instead the new
 * message gets an ADDITIONAL reply. (Review-hardened: spec §11.4 listed
 * brief_analysis as cancellable, but that silently drops the core deliverable.)
 */
export const PROTECTED_PURPOSES: ReadonlySet<OutboundPurpose> = new Set(['payment', 'brief_analysis']);

export function isProtectedPurpose(purpose: OutboundPurpose | undefined): boolean {
  return purpose ? PROTECTED_PURPOSES.has(purpose) : false;
}
