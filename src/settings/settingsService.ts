import { z } from 'zod';
import { env, isYooKassaConfigured } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

/**
 * DB-backed settings for the AI-manager and payments (spec §5, §7, §11).
 *
 * Stored as JSON blobs in the AppSetting KV table (one row per group) and
 * validated by Zod on read, so an old/partial blob is upgraded to the current
 * shape with defaults. Defaults are derived from env where sensible, so an
 * instance with no saved settings behaves like the pre-existing env config.
 *
 * Secrets are NEVER stored here: the YooKassa secret key lives only in env; the
 * UI sees `yookassaSecretConfigured` (a derived boolean), never the value.
 */

const AI_KEY = 'ai_manager';
const PAYMENT_KEY = 'payment';
const PORTFOLIO_KEY = 'portfolio';
const URGENT_KEY = 'urgent_notifications';
const BRIEF_KEY = 'brief';
const AI_STYLE_KEY = 'ai_style';
const CACHE_TTL_MS = 15_000;

export const DEFAULT_PORTFOLIO_URL = 'https://example.com/';

// ---------------------------------------------------------------------------
// AI-manager settings
// ---------------------------------------------------------------------------
export const AiManagerSettingsSchema = z.object({
  enabled: z.boolean().default(env.BOT_AUTOPILOT_ENABLED),
  mode: z.enum(['off', 'draft', 'auto']).default(env.BOT_DEFAULT_MODE === 'manual' ? 'draft' : 'auto'),

  communicationStyle: z
    .enum(['formal', 'business_friendly', 'friendly', 'custom'])
    .default('business_friendly'),
  customStyleNote: z.string().max(600).default(''),
  useVy: z.boolean().default(true),
  allowEmoji: z.boolean().default(false),
  maxEmojiPerMessage: z.coerce.number().int().min(0).max(10).default(0),

  ownerSpeechPickupEnabled: z.boolean().default(false),
  ownerSpeechBusinessAdapter: z.boolean().default(true),

  offTopicMode: z
    .enum(['answer_and_bridge', 'short_answer_and_bridge', 'bridge_only'])
    .default('short_answer_and_bridge'),

  // Live demo defaults human-like (spec: humanizer §4). instant is reserved for
  // unit/smoke runs: it stays the default ONLY outside production and ONLY when
  // BOT_DELAY_MODE=instant. Production/demo (or BOT_DELAY_MODE=realistic) → human_like.
  answerSpeedMode: z
    .enum(['instant', 'fast', 'human_like', 'custom'])
    .default(
      env.NODE_ENV === 'production'
        ? 'human_like'
        : env.BOT_DELAY_MODE === 'instant'
          ? 'instant'
          : 'human_like',
    ),
  minAnswerDelaySec: z.coerce.number().int().min(0).max(3600).default(env.MIN_DELAY_SECONDS),
  maxAnswerDelaySec: z.coerce.number().int().min(0).max(7200).default(env.MAX_DELAY_SECONDS),
  typingIndicatorEnabled: z.boolean().default(true),
  // Chunk long replies into human-sized messages by default (spec §4).
  messageChunkingEnabled: z.boolean().default(true),
  maxChunkLength: z.coerce.number().int().min(120).max(4000).default(500),

  // --- Humanizer 2.0 (spec humanizer_full_module §8). Layered ON TOP of
  // answerSpeedMode; defaults come from env so behavior is unchanged until a
  // settings row is saved. Not all of these are surfaced in the admin UI yet.
  humanizerEnabled: z.boolean().default(env.HUMANIZER_ENABLED),
  humanizerMode: z.enum(['off', 'fast', 'balanced', 'deep', 'custom']).default(env.HUMANIZER_MODE),
  quietWindowSec: z.coerce.number().int().min(0).max(60).default(Math.round(env.HUMANIZER_QUIET_MAX_MS / 1000)),
  readReceiptsEnabled: z.boolean().default(env.HUMANIZER_READ_RECEIPTS_ENABLED),
  followUpEnabled: z.boolean().default(env.HUMANIZER_FOLLOW_UP_ENABLED),
  followUpDelayMinutes: z.coerce.number().int().min(5).max(10080).default(env.HUMANIZER_FOLLOW_UP_DELAY_MINUTES),
  followUpMaxPerLead: z.coerce.number().int().min(0).max(5).default(env.HUMANIZER_FOLLOW_UP_MAX_PER_LEAD),

  workingHoursEnabled: z.boolean().default(false),
  workingHoursTimezone: z.string().default('Europe/Moscow'),
  workingHoursStart: z.string().default('10:00'),
  workingHoursEnd: z.string().default('21:00'),
  afterHoursMode: z
    .enum(['auto_reply', 'collect_lead', 'silent', 'draft_only'])
    .default('auto_reply'),

  pauseWhenHumanJoined: z.boolean().default(true),
  humanTakeoverMinutes: z.coerce.number().int().min(0).max(1440).default(60),

  askNicheQuestions: z.boolean().default(true),
  maxQuestionsPerMessage: z.coerce.number().int().min(1).max(6).default(4),

  freeAuditEnabled: z.boolean().default(true),
  freeAuditServiceId: z.string().nullable().default(null),

  paymentOfferEnabled: z.boolean().default(true),
  askPaymentAfterEstimate: z.boolean().default(true),
  handoffOnLowConfidence: z.boolean().default(true),

  // --- Demo-readiness controls (08 hardening spec §2) ---
  // Demo mode: tolerant of missing production credentials (e.g. YooKassa) so a
  // controlled demo can run; the demo doctor warns instead of failing.
  demoMode: z.boolean().default(false),
  // Read-receipt UX (spec §2): disabled | one check (sent/read) | two checks.
  readReceiptMode: z.enum(['disabled', 'sent_read', 'double_check']).default('double_check'),
});

export type AiManagerSettings = z.infer<typeof AiManagerSettingsSchema>;

// ---------------------------------------------------------------------------
// Payment settings
// ---------------------------------------------------------------------------
export const PaymentSettingsSchema = z.object({
  yookassaEnabled: z.boolean().default(env.PAYMENTS_MODE === 'yookassa'),
  bankTransferEnabled: z.boolean().default(false),
  sbpTransferEnabled: z.boolean().default(false),
  manualInvoiceEnabled: z.boolean().default(true),

  defaultPaymentMethod: z
    .enum(['yookassa', 'bank_transfer', 'sbp_transfer'])
    .nullable()
    .default(null),

  yookassaShopId: z.string().default(''),

  bankRecipientName: z.string().default(''),
  bankName: z.string().default(''),
  bankAccount: z.string().default(''),
  bankBik: z.string().default(''),
  bankCorrespondentAccount: z.string().default(''),
  inn: z.string().default(''),
  ogrnOrOgrnip: z.string().default(''),

  sbpPhone: z.string().default(''),
  sbpBankName: z.string().default(''),
  sbpRecipientName: z.string().default(''),

  requireReceiptForTransfer: z.boolean().default(true),
  autoAnalyzeReceipts: z.boolean().default(true),
  // null = always require manual admin approval; a number 0..1 auto-approves a
  // receipt whose analysis confidence (and amount/recipient match) clears it.
  autoApproveReceiptMinConfidence: z.number().min(0).max(1).nullable().default(null),
  // Receipt analysis mode (08 spec §2, §6): disabled (never auto-analyze) |
  // beta (analyze + escalate on any uncertainty) | strict (stronger checks).
  receiptAnalysisMode: z.enum(['disabled', 'beta', 'strict']).default('beta'),
});

export type PaymentSettings = z.infer<typeof PaymentSettingsSchema>;

/** What the UI/API is allowed to see: settings + derived, non-secret flags. */
export interface PaymentSettingsView extends PaymentSettings {
  yookassaSecretConfigured: boolean;
  effectiveShopId: string;
}

// ---------------------------------------------------------------------------
// Portfolio / cases settings (spec §3). Controls whether the AI links the
// portfolio site and tells relevant cases, and how it picks/limits them.
// ---------------------------------------------------------------------------
export const PortfolioSettingsSchema = z.object({
  portfolioEnabled: z.boolean().default(true),
  portfolioSourceUrl: z.string().default(DEFAULT_PORTFOLIO_URL),
  portfolioReplyMode: z
    .enum(['link_only', 'summary_and_link', 'relevant_cases_and_link'])
    .default('relevant_cases_and_link'),
  // May the bot bring up cases itself while selling (not only when asked)?
  portfolioAutoMentionEnabled: z.boolean().default(true),
  // Unknown niche → ask the niche first, or show strong universal cases now.
  portfolioAskNicheBeforeCases: z.boolean().default(false),
  portfolioMaxCasesInReply: z.coerce.number().int().min(1).max(5).default(3),
  portfolioIncludeTechStack: z.boolean().default(false),
  // May the bot mention NDA/private cases (without commercial details / links)?
  portfolioIncludePrivateCases: z.boolean().default(true),
  portfolioCtaAfterCases: z.boolean().default(true),
  portfolioAutoSyncEnabled: z.boolean().default(false),
  // ISO string (or null) — set by the "sync with site" action.
  portfolioLastSyncedAt: z.string().nullable().default(null),
});

export type PortfolioSettings = z.infer<typeof PortfolioSettingsSchema>;

// ---------------------------------------------------------------------------
// Urgent-intervention settings (spec §10). Thresholds + channels for the
// "менеджеру нужно вмешаться быстро" alerts.
// ---------------------------------------------------------------------------
export const UrgentSettingsSchema = z.object({
  urgentNotificationsEnabled: z.boolean().default(true),
  urgentTelegramEnabled: z.boolean().default(true),
  urgentPanelBadgeEnabled: z.boolean().default(true),
  urgentSoundEnabled: z.boolean().default(true),
  urgentPauseAutopilotOnCritical: z.boolean().default(true),
  urgentSendClientHandoffMessage: z.boolean().default(true),
  // Fire urgent Telegram pushes even during quiet/working-hours limits.
  urgentQuietHoursOverride: z.boolean().default(true),
  urgentMinSeverityToNotify: z.enum(['warning', 'urgent', 'critical']).default('warning'),
  urgentDedupWindowMinutes: z.coerce.number().int().min(1).max(1440).default(30),
  urgentRepeatedMessagesCount: z.coerce.number().int().min(2).max(20).default(3),
  urgentRepeatedMessagesWindowMinutes: z.coerce.number().int().min(1).max(240).default(5),
  urgentHotLeadBudgetRub: z.coerce.number().int().positive().nullable().default(100_000),
  urgentKeywords: z.array(z.string().max(80)).max(100).default([]),
});

export type UrgentSettings = z.infer<typeof UrgentSettingsSchema>;

// ---------------------------------------------------------------------------
// Brief settings (spec §1.2, §3.1). Controls whether/when the AI sends the
// development brief DOCX and how a filled brief is processed.
// ---------------------------------------------------------------------------
export const BriefSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  // Active BriefTemplate id (null = use the newest active template).
  templateId: z.string().nullable().default(null),
  // off = only manual from the UI; suggest = the bot offers to fill a brief;
  // auto = the bot sends the brief itself when the conditions below fire.
  autoSendMode: z.enum(['off', 'suggest', 'auto']).default('suggest'),
  // How many qualified fields must be collected before offering/sending a brief.
  sendAfterFieldsCount: z.coerce.number().int().min(0).max(20).default(2),
  sendWhenEstimateRequested: z.boolean().default(true),
  sendWhenClientReadyToStart: z.boolean().default(true),
  sendWhenProjectIsComplex: z.boolean().default(true),
  manualSendEnabled: z.boolean().default(true),
  // Do not auto-send a final estimate after parsing until a manager confirms.
  requireHumanReviewAfterParse: z.boolean().default(true),
  // Keep answering after the brief is parsed (never fall silent).
  continueDialogueAfterBriefCompleted: z.boolean().default(true),
  // Optional message overrides (empty = use the message template).
  sendMessageText: z.string().max(1500).default(''),
  receivedMessageText: z.string().max(1500).default(''),
  emptyMessageText: z.string().max(1500).default(''),
});
export type BriefSettings = z.infer<typeof BriefSettingsSchema>;

// ---------------------------------------------------------------------------
// Client-message style guard settings (spec §2). Default ON for client
// channels: plain, human, «вы», no long dash / bold / decorative dividers.
// ---------------------------------------------------------------------------
export const AiStyleSettingsSchema = z.object({
  noLongDash: z.boolean().default(true),
  noMarkdownBold: z.boolean().default(true),
  noDecorativeStars: z.boolean().default(true),
  shortHumanReplies: z.boolean().default(true),
  useVyTone: z.boolean().default(true),
  offtopicHumor: z.boolean().default(true),
});
export type AiStyleSettings = z.infer<typeof AiStyleSettingsSchema>;

/** Severity ordering for min-severity gating & max-merge (spec §10, §11). */
export const URGENT_SEVERITY_ORDER = ['info', 'warning', 'urgent', 'critical'] as const;
export type UrgentSeverity = (typeof URGENT_SEVERITY_ORDER)[number];

export function severityRank(severity: string): number {
  const idx = (URGENT_SEVERITY_ORDER as readonly string[]).indexOf(severity);
  return idx < 0 ? 0 : idx;
}

// ---------------------------------------------------------------------------
// Cached load / save
// ---------------------------------------------------------------------------
interface CacheEntry<T> {
  value: T;
  at: number;
}
let aiCache: CacheEntry<AiManagerSettings> | null = null;
let paymentCache: CacheEntry<PaymentSettings> | null = null;
let portfolioCache: CacheEntry<PortfolioSettings> | null = null;
let urgentCache: CacheEntry<UrgentSettings> | null = null;
let briefCache: CacheEntry<BriefSettings> | null = null;
let aiStyleCache: CacheEntry<AiStyleSettings> | null = null;

async function readBlob(key: string): Promise<Record<string, unknown>> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key } });
    return (row?.valueJson as Record<string, unknown> | undefined) ?? {};
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error, key }, 'settings read failed');
    return {};
  }
}

export async function getAiSettings(): Promise<AiManagerSettings> {
  const now = Date.now();
  if (aiCache && now - aiCache.at < CACHE_TTL_MS) return aiCache.value;
  const value = AiManagerSettingsSchema.parse(await readBlob(AI_KEY));
  aiCache = { value, at: now };
  return value;
}

/**
 * Last-loaded AI settings (or schema defaults) WITHOUT awaiting the DB — for
 * hot sync paths (delay planning). Kicks off a background refresh when stale.
 */
export function getCachedAiSettings(): AiManagerSettings {
  if (!aiCache) {
    void getAiSettings().catch(() => undefined);
    return AiManagerSettingsSchema.parse({});
  }
  if (Date.now() - aiCache.at >= CACHE_TTL_MS) void getAiSettings().catch(() => undefined);
  return aiCache.value;
}

export async function saveAiSettings(patch: Partial<AiManagerSettings>): Promise<AiManagerSettings> {
  const current = await getAiSettings();
  const next = AiManagerSettingsSchema.parse({ ...current, ...patch });
  await prisma.appSetting.upsert({
    where: { key: AI_KEY },
    create: { key: AI_KEY, valueJson: next as any },
    update: { valueJson: next as any },
  });
  aiCache = { value: next, at: Date.now() };
  return next;
}

async function readPaymentSettings(): Promise<PaymentSettings> {
  const now = Date.now();
  if (paymentCache && now - paymentCache.at < CACHE_TTL_MS) return paymentCache.value;
  const value = PaymentSettingsSchema.parse(await readBlob(PAYMENT_KEY));
  paymentCache = { value, at: now };
  return value;
}

export async function getPaymentSettings(): Promise<PaymentSettings> {
  return readPaymentSettings();
}

/** Payment settings enriched with derived, non-secret flags for the admin API. */
export async function getPaymentSettingsView(): Promise<PaymentSettingsView> {
  const settings = await readPaymentSettings();
  return {
    ...settings,
    yookassaSecretConfigured: Boolean(env.YOOKASSA_SECRET_KEY),
    effectiveShopId: settings.yookassaShopId || env.YOOKASSA_SHOP_ID,
  };
}

export async function savePaymentSettings(
  patch: Partial<PaymentSettings>,
): Promise<PaymentSettingsView> {
  const current = await readPaymentSettings();
  // Never accept secret-like fields through settings; the secret stays in env.
  const { ...safe } = patch;
  const next = PaymentSettingsSchema.parse({ ...current, ...safe });
  await prisma.appSetting.upsert({
    where: { key: PAYMENT_KEY },
    create: { key: PAYMENT_KEY, valueJson: next as any },
    update: { valueJson: next as any },
  });
  paymentCache = { value: next, at: Date.now() };
  return getPaymentSettingsView();
}

// ---------------------------------------------------------------------------
// Portfolio settings load / save
// ---------------------------------------------------------------------------
export async function getPortfolioSettings(): Promise<PortfolioSettings> {
  const now = Date.now();
  if (portfolioCache && now - portfolioCache.at < CACHE_TTL_MS) return portfolioCache.value;
  const value = PortfolioSettingsSchema.parse(await readBlob(PORTFOLIO_KEY));
  portfolioCache = { value, at: now };
  return value;
}

export async function savePortfolioSettings(
  patch: Partial<PortfolioSettings>,
): Promise<PortfolioSettings> {
  const current = await getPortfolioSettings();
  const next = PortfolioSettingsSchema.parse({ ...current, ...patch });
  await prisma.appSetting.upsert({
    where: { key: PORTFOLIO_KEY },
    create: { key: PORTFOLIO_KEY, valueJson: next as any },
    update: { valueJson: next as any },
  });
  portfolioCache = { value: next, at: Date.now() };
  return next;
}

// ---------------------------------------------------------------------------
// Urgent-notification settings load / save
// ---------------------------------------------------------------------------
export async function getUrgentSettings(): Promise<UrgentSettings> {
  const now = Date.now();
  if (urgentCache && now - urgentCache.at < CACHE_TTL_MS) return urgentCache.value;
  const value = UrgentSettingsSchema.parse(await readBlob(URGENT_KEY));
  urgentCache = { value, at: now };
  return value;
}

export async function saveUrgentSettings(
  patch: Partial<UrgentSettings>,
): Promise<UrgentSettings> {
  const current = await getUrgentSettings();
  const next = UrgentSettingsSchema.parse({ ...current, ...patch });
  await prisma.appSetting.upsert({
    where: { key: URGENT_KEY },
    create: { key: URGENT_KEY, valueJson: next as any },
    update: { valueJson: next as any },
  });
  urgentCache = { value: next, at: Date.now() };
  return next;
}

// ---------------------------------------------------------------------------
// Brief settings load / save
// ---------------------------------------------------------------------------
export async function getBriefSettings(): Promise<BriefSettings> {
  const now = Date.now();
  if (briefCache && now - briefCache.at < CACHE_TTL_MS) return briefCache.value;
  const value = BriefSettingsSchema.parse(await readBlob(BRIEF_KEY));
  briefCache = { value, at: now };
  return value;
}

export async function saveBriefSettings(patch: Partial<BriefSettings>): Promise<BriefSettings> {
  const current = await getBriefSettings();
  const next = BriefSettingsSchema.parse({ ...current, ...patch });
  await prisma.appSetting.upsert({
    where: { key: BRIEF_KEY },
    create: { key: BRIEF_KEY, valueJson: next as any },
    update: { valueJson: next as any },
  });
  briefCache = { value: next, at: Date.now() };
  return next;
}

// ---------------------------------------------------------------------------
// AI style-guard settings load / save
// ---------------------------------------------------------------------------
export async function getAiStyleSettings(): Promise<AiStyleSettings> {
  const now = Date.now();
  if (aiStyleCache && now - aiStyleCache.at < CACHE_TTL_MS) return aiStyleCache.value;
  const value = AiStyleSettingsSchema.parse(await readBlob(AI_STYLE_KEY));
  aiStyleCache = { value, at: now };
  return value;
}

/** Last-loaded style settings (or defaults) without awaiting the DB (send path). */
export function getCachedAiStyleSettings(): AiStyleSettings {
  if (!aiStyleCache) {
    void getAiStyleSettings().catch(() => undefined);
    return AiStyleSettingsSchema.parse({});
  }
  if (Date.now() - aiStyleCache.at >= CACHE_TTL_MS) void getAiStyleSettings().catch(() => undefined);
  return aiStyleCache.value;
}

export async function saveAiStyleSettings(patch: Partial<AiStyleSettings>): Promise<AiStyleSettings> {
  const current = await getAiStyleSettings();
  const next = AiStyleSettingsSchema.parse({ ...current, ...patch });
  await prisma.appSetting.upsert({
    where: { key: AI_STYLE_KEY },
    create: { key: AI_STYLE_KEY, valueJson: next as any },
    update: { valueJson: next as any },
  });
  aiStyleCache = { value: next, at: Date.now() };
  return next;
}

export function invalidateSettingsCache(): void {
  aiCache = null;
  paymentCache = null;
  portfolioCache = null;
  urgentCache = null;
  briefCache = null;
  aiStyleCache = null;
}

// ---------------------------------------------------------------------------
// Derived helpers
// ---------------------------------------------------------------------------
export interface AvailablePaymentMethods {
  yookassa: boolean;
  bankTransfer: boolean;
  sbp: boolean;
  manualInvoice: boolean;
  any: boolean;
}

/**
 * Which payment methods the AI may actually offer, combining the admin toggles
 * with real configuration (YooKassa needs a secret + shop id; a transfer needs
 * requisites). This is the single source of truth for "what can we propose".
 */
export function availablePaymentMethods(
  settings: PaymentSettings,
  deps: { yookassaConfigured?: boolean } = {},
): AvailablePaymentMethods {
  const yookassaConfigured = deps.yookassaConfigured ?? isYooKassaConfigured();
  const yookassa = settings.yookassaEnabled && yookassaConfigured;
  const bankTransfer =
    settings.bankTransferEnabled && Boolean(settings.bankAccount && settings.bankRecipientName);
  const sbp = settings.sbpTransferEnabled && Boolean(settings.sbpPhone && settings.sbpRecipientName);
  const manualInvoice = settings.manualInvoiceEnabled;
  return {
    yookassa,
    bankTransfer,
    sbp,
    manualInvoice,
    any: yookassa || bankTransfer || sbp || manualInvoice,
  };
}
