import { config as loadDotenv } from 'dotenv';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { z } from 'zod';

// Prefer local developer overrides, then fall back to .env. Existing process.env
// values keep precedence, which is important on hosting platforms.
loadDotenv({ path: '.env.local', override: false });
loadDotenv({ path: '.env', override: false });

// Route outbound fetch (Telegram / OpenAI) through a proxy when HTTP(S)_PROXY is
// set — required where those APIs are blocked (e.g. RU hosting can't reach
// api.telegram.org directly). NO_PROXY bypasses it (e.g. api.yookassa.ru). Gated
// on the env var, so default deployments are unaffected. Placed here so every
// entrypoint (server + one-off scripts) that imports config gets it.
if (
  process.env.HTTPS_PROXY ||
  process.env.HTTP_PROXY ||
  process.env.https_proxy ||
  process.env.http_proxy
) {
  setGlobalDispatcher(new EnvHttpProxyAgent());
}

const booleanFromEnv = z
  .union([z.boolean(), z.string(), z.number()])
  .optional()
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (!value) return false;
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  });

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3000'),

  DATABASE_URL: z
    .string()
    .default('postgresql://postgres:postgres@localhost:5432/account_agent'),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_WEBHOOK_SECRET: z.string().default(''),
  // webhook = Telegram POSTs to /telegram/webhook (needs the server reachable
  // from Telegram). polling = the bot pulls updates via getUpdates (outbound,
  // works behind a proxy where inbound is blocked, e.g. RU hosting).
  TELEGRAM_MODE: z.enum(['webhook', 'polling']).default('webhook'),
  ADMIN_CHAT_ID: z.string().default(''),
  // Telegram Bot API client hardening: per-request timeout, bounded retry on
  // 429 (honoring parameters.retry_after) / 5xx / network errors, and a light
  // per-chat send spacing so retries can't spam a single conversation.
  TELEGRAM_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  TELEGRAM_MAX_RETRIES: z.coerce.number().int().nonnegative().default(2),
  TELEGRAM_MIN_SEND_INTERVAL_MS: z.coerce.number().int().nonnegative().default(1_000),

  OPENAI_API_KEY: z.string().default(''),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),

  // --- Runtime LLM gateway (preferred names). When set, LLM_* win over the
  // legacy OPENAI_* values above; when empty, OPENAI_* keep working unchanged.
  // provider: openai | openrouter | custom; openrouter adds attribution headers.
  // Empty LLM_PROVIDER = auto: "openrouter" when the base URL is openrouter.ai.
  LLM_PROVIDER: z.enum(['openai', 'openrouter', 'custom', '']).default(''),
  LLM_BASE_URL: z.string().default(''),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default(''),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().optional(),
  LLM_MAX_RETRIES: z.coerce.number().int().nonnegative().optional(),
  // Comma-separated. Allowlist empty = any model allowed. Fallbacks are tried
  // in order on transient (429/5xx/network) failures of the primary model.
  LLM_MODEL_ALLOWLIST: z.string().default(''),
  LLM_FALLBACK_MODELS: z.string().default(''),
  // OpenRouter attribution headers (recommended by OpenRouter, optional).
  OPENROUTER_SITE_URL: z.string().default(''),
  OPENROUTER_APP_TITLE: z.string().default('AI Manager'),

  // Embeddings may use a different provider than chat (e.g. chat via
  // OpenRouter, embeddings via OpenAI). Empty values inherit the LLM config.
  EMBEDDING_PROVIDER: z.enum(['openai', 'openrouter', 'custom', 'disabled', '']).default(''),
  EMBEDDING_BASE_URL: z.string().default(''),
  EMBEDDING_API_KEY: z.string().default(''),
  // Auth for all LLM/embedding calls:
  //   api_key       — Bearer OPENAI_API_KEY (default; standard platform key)
  //   access_token  — Bearer OPENAI_ACCESS_TOKEN (a static token you paste)
  //   oauth         — "Sign in with ChatGPT": OAuth2 PKCE + auto-refresh, token
  //                   stored in the OAuthToken table (run `npm run oauth:login`)
  OPENAI_AUTH_MODE: z.enum(['api_key', 'access_token', 'oauth']).default('api_key'),
  OPENAI_ACCESS_TOKEN: z.string().default(''),
  // Extra request headers as a JSON object, e.g. account id / beta / proxy flags:
  // {"chatgpt-account-id":"...","OpenAI-Beta":"..."}
  OPENAI_EXTRA_HEADERS: z.string().default(''),
  // Per-request timeout + bounded retry (429/5xx/network) for reply reliability.
  OPENAI_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  OPENAI_MAX_RETRIES: z.coerce.number().int().nonnegative().default(2),

  // "Sign in with ChatGPT" OAuth (used only when OPENAI_AUTH_MODE=oauth).
  // Endpoints/client id default to Codex CLI values — UNOFFICIAL, verify against
  // your setup; all overridable. There is no client secret (public PKCE client).
  OAUTH_AUTHORIZE_URL: z.string().url().default('https://auth.openai.com/oauth/authorize'),
  OAUTH_TOKEN_URL: z.string().url().default('https://auth.openai.com/oauth/token'),
  OAUTH_CLIENT_ID: z.string().default('app_EMoamEEZ73f0CkXaXp7hrann'),
  OAUTH_SCOPE: z.string().default('openid profile email offline_access'),
  OAUTH_REDIRECT_PORT: z.coerce.number().int().positive().default(1455),
  OAUTH_REDIRECT_PATH: z.string().default('/auth/callback'),
  // 32-byte key (hex/base64/passphrase → sha256) for AES-256-GCM token-at-rest
  // encryption. Strongly recommended in production; empty = plaintext storage.
  OAUTH_TOKEN_ENC_KEY: z.string().default(''),
  // Refresh the access token this many seconds before it expires.
  OAUTH_REFRESH_LEEWAY_SECONDS: z.coerce.number().int().nonnegative().default(120),

  YOOKASSA_SHOP_ID: z.string().default(''),
  YOOKASSA_SECRET_KEY: z.string().default(''),
  YOOKASSA_RETURN_URL: z.string().url().default('https://example.com/payment-return'),
  // mock = local fake confirmation URL (no real YooKassa call); yookassa = live API.
  PAYMENTS_MODE: z.enum(['mock', 'yookassa']).default('yookassa'),

  BOT_DELAY_MODE: z.enum(['instant', 'realistic']).default('instant'),

  // --- Humanizer 2.0 (spec humanizer_full_module §7). The "живое
  // поведение" layer: burst debounce, read receipts, typing loop, human chunks,
  // scenario pacing, follow-ups. Legacy BOT_DELAY_MODE/MIN/MAX_DELAY_SECONDS stay
  // as a fallback, but this is the main layer in live mode.
  HUMANIZER_ENABLED: booleanFromEnv.default(true),
  HUMANIZER_MODE: z.enum(['off', 'fast', 'balanced', 'deep', 'custom']).default('balanced'),
  HUMANIZER_BURST_WINDOW_MS: z.coerce.number().int().nonnegative().default(14_000),
  HUMANIZER_QUIET_MIN_MS: z.coerce.number().int().nonnegative().default(2_500),
  HUMANIZER_QUIET_MAX_MS: z.coerce.number().int().nonnegative().default(9_000),
  HUMANIZER_READ_RECEIPTS_ENABLED: booleanFromEnv.default(true),
  HUMANIZER_READ_DELAY_MIN_MS: z.coerce.number().int().nonnegative().default(800),
  HUMANIZER_READ_DELAY_MAX_MS: z.coerce.number().int().nonnegative().default(4_500),
  HUMANIZER_TYPING_ENABLED: booleanFromEnv.default(true),
  HUMANIZER_TYPING_PULSE_MS: z.coerce.number().int().positive().default(3_800),
  HUMANIZER_TYPING_MIN_MS: z.coerce.number().int().nonnegative().default(900),
  HUMANIZER_TYPING_MAX_MS: z.coerce.number().int().nonnegative().default(12_000),
  HUMANIZER_CHUNKING_ENABLED: booleanFromEnv.default(true),
  HUMANIZER_MAX_CHUNKS: z.coerce.number().int().min(1).max(8).default(4),
  HUMANIZER_MAX_CHUNK_LENGTH: z.coerce.number().int().min(160).max(4000).default(520),
  HUMANIZER_INTER_CHUNK_MIN_MS: z.coerce.number().int().nonnegative().default(900),
  HUMANIZER_INTER_CHUNK_MAX_MS: z.coerce.number().int().nonnegative().default(3_200),
  HUMANIZER_BRIEF_ACK_DELAY_MIN_MS: z.coerce.number().int().nonnegative().default(2_500),
  HUMANIZER_BRIEF_ACK_DELAY_MAX_MS: z.coerce.number().int().nonnegative().default(9_000),
  HUMANIZER_BRIEF_ANALYSIS_DELAY_MIN_MS: z.coerce.number().int().nonnegative().default(35_000),
  HUMANIZER_BRIEF_ANALYSIS_DELAY_MAX_MS: z.coerce.number().int().nonnegative().default(120_000),
  HUMANIZER_FOLLOW_UP_ENABLED: booleanFromEnv.default(true),
  HUMANIZER_FOLLOW_UP_DELAY_MINUTES: z.coerce.number().int().positive().default(360),
  HUMANIZER_FOLLOW_UP_MAX_PER_LEAD: z.coerce.number().int().min(0).max(5).default(2),
  HUMANIZER_NIGHT_SLOWDOWN_ENABLED: booleanFromEnv.default(true),
  HUMANIZER_TIMEZONE: z.string().default('Europe/Moscow'),

  // --- Brain 3.0 (spec brain_core_v3 §33). Feature-flagged "thinking"
  // layer (context → signals → dossier → score → goal → strategy → compose →
  // critic) between the inbound message and generation. Default OFF: when off,
  // the existing MVP-v2 path runs unchanged. Reuses existing models (no migration).
  BRAIN_ENABLED: booleanFromEnv.default(false),
  BRAIN_AUTOPILOT_MODE: z.enum(['off', 'draft', 'safe', 'sales', 'full']).default('sales'),
  BRAIN_LOG_DECISIONS: booleanFromEnv.default(true),
  BRAIN_MAX_QUESTIONS_PER_REPLY: z.coerce.number().int().min(1).max(4).default(1),
  BRAIN_MIN_CONFIDENCE_AUTO: z.coerce.number().min(0).max(1).default(0.72),
  BRAIN_LOW_CONFIDENCE_HANDOFF: z.coerce.number().min(0).max(1).default(0.55),
  BRAIN_HOT_LEAD_NOTIFY_SCORE: z.coerce.number().int().min(0).max(100).default(75),
  BRAIN_RISK_HANDOFF_SCORE: z.coerce.number().int().min(0).max(100).default(70),
  BRAIN_APPROVAL_PRICE_THRESHOLD_RUB: z.coerce.number().int().nonnegative().default(50_000),
  // Persona: 'assistant' = the owner's helper (never claims to BE the owner — the
  // honesty boundary); 'owner' = writes in the first person AS the business owner
  // (the operator's explicit choice; the false-identity guard is disabled here).
  BOT_IDENTITY_MODE: z.enum(['assistant', 'owner']).default('assistant'),
  // When true the bot quotes fixed catalog prices and drives to payment itself
  // (price/identity questions are NOT routed to a human). Off = cautious mode.
  BOT_AUTONOMOUS_PRICING: booleanFromEnv.default(false),
  // Strip markdown (*, **, `, #) and normalize long dashes (— – ―) to '-' on
  // every outgoing client message. On by default — clients want plain text.
  REPLY_STRIP_FORMATTING: booleanFromEnv.default(true),
  // Human-voice text layer: injects the HUMAN_VOICE_RULES directive into every
  // generated reply and runs the deterministic humanizeText de-robotizer (strips
  // canned openers/closers, sycophancy, corporate filler) in the Reply Critic.
  // On by default. Operational kill-switch: set false to fall back to the raw
  // model text (still safety-validated) without a code change.
  REPLY_HUMANIZE_ENABLED: booleanFromEnv.default(true),
  BOT_AUTOPILOT_ENABLED: booleanFromEnv.default(true),
  BOT_DEFAULT_MODE: z.enum(['autopilot', 'manual']).default('autopilot'),
  MIN_DELAY_SECONDS: z.coerce.number().int().nonnegative().default(60),
  MAX_DELAY_SECONDS: z.coerce.number().int().nonnegative().default(1800),
  ADMIN_APPROVAL_FOR_IDENTITY_QUESTIONS: booleanFromEnv.default(true),
  BIG_OFFER_THRESHOLD_RUB: z.coerce.number().int().positive().default(20000),

  ADMIN_API_TOKEN: z.string().default(''),
  // Admin panel login (username + password). The panel POSTs these to
  // /admin/login and, on success, receives ADMIN_API_TOKEN to use as the bearer
  // for the /admin/* API — so the operator only ever types a login + password.
  ADMIN_USER: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().default(''),

  // Admin dashboard "today/this week/this month" boundaries are computed in
  // UTC shifted by this many minutes. Default 0 = UTC. Set to your real
  // timezone offset (e.g. 180 for Moscow) so "today's revenue" matches your
  // actual calendar day.
  DASHBOARD_TZ_OFFSET_MINUTES: z.coerce.number().int().default(0),

  // Safety gate for every LLM-generated reply (model/prompt leaks, false
  // identity, PII, overpromises → human approval). Independent of style memory:
  // memory can be off while risky replies still must not reach the client.
  REPLY_VALIDATOR_ENABLED: booleanFromEnv.default(true),

  // Style-memory / conversation-ingestion module.
  STYLE_MEMORY_ENABLED: booleanFromEnv.default(false),
  STYLE_MEMORY_TOP_K: z.coerce.number().int().positive().default(5),
  STYLE_MEMORY_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.72),
  IMPORT_REDACT_LEVEL: z.enum(['low', 'medium', 'high']).default('medium'),
  // Names/usernames that identify the account OWNER in imported exports
  // (comma-separated). Replace with your own before importing chat history.
  OWNER_ALIASES: z.string().default('Owner,Менеджер,Я'),
  EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(1536),

  // Retrieval tuning / safety. All of these only take effect on the style-memory
  // path (STYLE_MEMORY_ENABLED=true); defaults preserve prior behavior closely.
  // Cap for the TS cosine fallback candidate pool (used only when pgvector is
  // absent) — bounds per-query CPU on large corpora.
  STYLE_MEMORY_MAX_CANDIDATES: z.coerce.number().int().positive().default(500),
  // Weight of an example's stored qualityScore when re-ranking retrieval hits.
  // 0 = rank purely by embedding similarity (old behavior); 0.1 = light nudge.
  STYLE_MEMORY_QUALITY_WEIGHT: z.coerce.number().min(0).max(1).default(0.1),
  // Re-redact retrieved examples/style chunks before they enter the prompt, so a
  // redaction miss at import time cannot leak PII/secrets into a live reply.
  STYLE_MEMORY_REDACT_RETRIEVED: booleanFromEnv.default(true),

  // In-process embedding cache: dedupes repeated identical query embeddings
  // (popular questions, reindex re-runs). EMBED_CACHE_MAX=0 disables it.
  EMBED_CACHE_MAX: z.coerce.number().int().nonnegative().default(2000),
  EMBED_CACHE_TTL_MINUTES: z.coerce.number().int().nonnegative().default(60),

  // Per-lead rolling memory (opt-in). Summarizes a long conversation so replies
  // aren't limited to the last 20 messages. Off by default: adds one cheap LLM
  // call only when a lead crosses LEAD_MEMORY_REFRESH_EVERY new user messages.
  LEAD_MEMORY_ENABLED: booleanFromEnv.default(false),
  LEAD_MEMORY_REFRESH_EVERY: z.coerce.number().int().positive().default(6),
  LEAD_MEMORY_MAX_CHARS: z.coerce.number().int().positive().default(800),

  // Memory import (admin upload of a Telegram export). Max upload size (MB); the
  // file is streamed to disk, not buffered. MAX_PARSE_MB rejects an extracted
  // export too large to JSON.parse safely; MAX_MESSAGES caps how many are stored.
  MEMORY_UPLOAD_MAX_MB: z.coerce.number().int().positive().default(512),
  MEMORY_PARSE_MAX_MB: z.coerce.number().int().positive().default(200),
  MEMORY_IMPORT_MAX_MESSAGES: z.coerce.number().int().positive().default(40000),

  // Transfer/SBP receipt analysis (spec §6). Files are stored under this dir and
  // served via an admin-authenticated route. Vision is opt-in: when enabled and
  // the model supports images, the raw receipt image is analyzed; otherwise the
  // analyzer works from OCR/caption text and low-confidence receipts go to the
  // admin for manual review.
  RECEIPT_STORAGE_DIR: z.string().default('data/receipts'),
  RECEIPT_VISION_ENABLED: booleanFromEnv.default(false),
  RECEIPT_UPLOAD_MAX_MB: z.coerce.number().int().positive().default(20),

  // Development-brief DOCX workflow (spec: brief_docx_workflow). Sent + uploaded
  // brief files are stored under this dir and served via an admin route. The
  // shipped default template lives under assets/brief and is seeded as the active
  // template at boot when none exists.
  BRIEF_STORAGE_DIR: z.string().default('data/briefs'),
  BRIEF_UPLOAD_MAX_MB: z.coerce.number().int().positive().default(25),
  // Use the LLM to enrich brief extraction (falls back to deterministic parsing).
  BRIEF_LLM_EXTRACTION_ENABLED: booleanFromEnv.default(true),
});

export type Env = z.infer<typeof EnvSchema>;

export const env: Env = EnvSchema.parse(process.env);

export type LlmProvider = 'openai' | 'openrouter' | 'custom';

/** Split a comma-separated env value into trimmed non-empty entries. */
export function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Effective LLM base URL: LLM_BASE_URL wins, legacy OPENAI_BASE_URL is the fallback. */
export function llmBaseUrl(): string {
  return env.LLM_BASE_URL || env.OPENAI_BASE_URL;
}

/** Effective chat model: LLM_MODEL wins, legacy OPENAI_MODEL is the fallback. */
export function llmModel(): string {
  return env.LLM_MODEL || env.OPENAI_MODEL;
}

/**
 * Effective provider. Explicit LLM_PROVIDER wins; otherwise auto-detected from
 * the base URL so `OPENAI_BASE_URL=https://openrouter.ai/api/v1` keeps working.
 */
export function llmProvider(): LlmProvider {
  if (env.LLM_PROVIDER) return env.LLM_PROVIDER as LlmProvider;
  return llmBaseUrl().includes('openrouter.ai') ? 'openrouter' : 'openai';
}

export function llmTimeoutMs(): number {
  return env.LLM_TIMEOUT_MS ?? env.OPENAI_TIMEOUT_MS;
}

export function llmMaxRetries(): number {
  return env.LLM_MAX_RETRIES ?? env.OPENAI_MAX_RETRIES;
}

export function llmModelAllowlist(): string[] {
  return splitList(env.LLM_MODEL_ALLOWLIST);
}

export function llmFallbackModels(): string[] {
  return splitList(env.LLM_FALLBACK_MODELS);
}

/** Embedding endpoint/credential; empty values inherit the chat LLM config. */
export function embeddingBaseUrl(): string {
  return env.EMBEDDING_BASE_URL || llmBaseUrl();
}

export function embeddingProvider(): LlmProvider | 'disabled' {
  if (env.EMBEDDING_PROVIDER) return env.EMBEDDING_PROVIDER as LlmProvider | 'disabled';
  return embeddingBaseUrl().includes('openrouter.ai') ? 'openrouter' : 'openai';
}

/**
 * True when the configured auth mode has a usable credential. LLM_API_KEY (the
 * gateway-style name) counts as an api_key credential. For oauth mode this
 * checks only that a client id is configured — actual token presence is
 * verified at call time (a missing/expired token degrades to the safe fallback).
 */
export function hasLlmCredentials(): boolean {
  if (env.LLM_API_KEY) return true;
  if (env.OPENAI_AUTH_MODE === 'oauth') return Boolean(env.OAUTH_CLIENT_ID);
  if (env.OPENAI_AUTH_MODE === 'access_token') return Boolean(env.OPENAI_ACCESS_TOKEN);
  return Boolean(env.OPENAI_API_KEY);
}

export function isOpenAIConfigured(): boolean {
  return Boolean(hasLlmCredentials() && llmBaseUrl() && llmModel());
}

export function isYooKassaConfigured(): boolean {
  return Boolean(env.YOOKASSA_SHOP_ID && env.YOOKASSA_SECRET_KEY);
}

export function isEmbeddingConfigured(): boolean {
  if (embeddingProvider() === 'disabled') return false;
  const hasEmbeddingCredential = Boolean(env.EMBEDDING_API_KEY) || hasLlmCredentials();
  return Boolean(hasEmbeddingCredential && embeddingBaseUrl() && env.EMBEDDING_MODEL);
}

export function ownerAliases(): string[] {
  return env.OWNER_ALIASES.split(',')
    .map((alias) => alias.trim())
    .filter(Boolean);
}

export function assertRuntimeEnv(): void {
  const warnings: string[] = [];

  if (!env.TELEGRAM_BOT_TOKEN) warnings.push('TELEGRAM_BOT_TOKEN is empty');
  if (!env.ADMIN_CHAT_ID) warnings.push('ADMIN_CHAT_ID is empty');
  if (!isOpenAIConfigured()) {
    warnings.push('LLM not configured: set LLM_MODEL/LLM_API_KEY (or legacy OPENAI_MODEL/OPENAI_API_KEY)');
  }
  if (env.PAYMENTS_MODE === 'yookassa' && !isYooKassaConfigured()) {
    warnings.push('YooKassa is not configured (set PAYMENTS_MODE=mock for local tests)');
  }
  if (env.PAYMENTS_MODE === 'mock' && env.NODE_ENV === 'production') {
    warnings.push('PAYMENTS_MODE=mock in production — payments are FAKE; set PAYMENTS_MODE=yookassa');
  }

  // Model allowlist is a hard guarantee: in production a misconfigured model
  // must fail fast instead of silently talking to an unexpected provider/model.
  const allowlist = llmModelAllowlist();
  if (allowlist.length > 0 && !allowlist.includes(llmModel())) {
    const message = `LLM_MODEL "${llmModel()}" is not in LLM_MODEL_ALLOWLIST (${allowlist.join(', ')})`;
    if (env.NODE_ENV === 'production') throw new Error(`[env] ${message}`);
    warnings.push(message);
  }
  if (env.NODE_ENV === 'production' && !env.ADMIN_PASSWORD && env.ADMIN_API_TOKEN) {
    warnings.push('ADMIN_PASSWORD is empty in production — the admin panel login is unusable/unsafe');
  }

  if (warnings.length > 0 && env.NODE_ENV !== 'test') {
    for (const warning of warnings) {
      console.warn(`[env] ${warning}`);
    }
  }
}
