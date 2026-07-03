import {
  embeddingBaseUrl,
  embeddingProvider,
  env,
  llmBaseUrl,
  llmFallbackModels,
  llmMaxRetries,
  llmModelAllowlist,
  llmProvider,
  llmTimeoutMs,
  type LlmProvider,
} from '../config/env';
import { logger } from '../utils/logger';

/**
 * Single OpenAI-compatible client for every LLM/embedding call. Centralizes:
 *   - provider config: openai | openrouter | custom (LLM_* env with legacy
 *     OPENAI_* fallback); OpenRouter gets its attribution headers;
 *   - auth mode: a plain API key OR an access token (e.g. from `codex login` /
 *     a ChatGPT/OpenAI-account session or a local Codex proxy);
 *   - custom base URL + extra headers (account id, beta flags, proxy headers);
 *   - a request timeout and bounded retry/backoff on transient failures;
 *   - a model fallback chain (LLM_FALLBACK_MODELS) constrained by the
 *     allowlist (LLM_MODEL_ALLOWLIST) for transient provider errors.
 *
 * The pure helpers (resolveAuthorization/parseExtraHeaders/isRetriableStatus/
 * backoffMs/buildModelChain) and the injectable `fetchImpl` make this unit
 * testable offline.
 */

export type FetchLike = (url: string, init: any) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
}>;

export interface LlmRequestOptions {
  fetchImpl?: FetchLike;
  retries?: number;
  timeoutMs?: number;
  baseDelayMs?: number;
}

/** Build the Authorization header value from auth mode + credentials. Pure. */
export function resolveAuthorization(
  mode: string,
  apiKey: string,
  accessToken: string,
): string | undefined {
  if (mode === 'access_token') return accessToken ? `Bearer ${accessToken}` : undefined;
  return apiKey ? `Bearer ${apiKey}` : undefined;
}

/** Parse OPENAI_EXTRA_HEADERS (a JSON object of string→string). Pure, never throws. */
export function parseExtraHeaders(raw: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') out[key] = value;
    }
    return out;
  } catch {
    logger.warn('OPENAI_EXTRA_HEADERS is not valid JSON — ignoring');
    return {};
  }
}

export type LlmCallKind = 'chat' | 'embedding';

export interface LlmProviderConfig {
  provider: LlmProvider;
  baseUrl: string;
  /** Explicit gateway key for this call kind ('' = use the legacy auth modes). */
  apiKey: string;
}

/** Resolve the provider/base URL/key for a call kind. Embeddings inherit chat config when unset. */
export function getLlmProviderConfig(kind: LlmCallKind): LlmProviderConfig {
  if (kind === 'embedding') {
    const provider = embeddingProvider();
    const baseUrl = embeddingBaseUrl();
    // Only inherit the chat gateway key when embeddings hit the SAME base URL as
    // chat. If EMBEDDING_BASE_URL points at a different provider without its own
    // EMBEDDING_API_KEY, do NOT leak LLM_API_KEY there — fall through to the
    // legacy OPENAI_* auth (or none), which is the safe, explicit path.
    const apiKey = env.EMBEDDING_API_KEY || (baseUrl === llmBaseUrl() ? env.LLM_API_KEY : '');
    return {
      provider: provider === 'disabled' ? 'openai' : provider,
      baseUrl,
      apiKey,
    };
  }
  return { provider: llmProvider(), baseUrl: llmBaseUrl(), apiKey: env.LLM_API_KEY };
}

export async function buildHeaders(kind: LlmCallKind = 'chat'): Promise<Record<string, string>> {
  const config = getLlmProviderConfig(kind);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (config.apiKey) {
    // Gateway-style key (LLM_API_KEY / EMBEDDING_API_KEY) wins over legacy modes.
    headers.Authorization = `Bearer ${config.apiKey}`;
  } else if (env.OPENAI_AUTH_MODE === 'oauth') {
    // Dynamic import so the api_key / access_token paths never load the OAuth
    // client (and its prisma dependency).
    const { getValidAccessToken } = await import('./oauthClient');
    const { accessToken, accountId } = await getValidAccessToken();
    headers.Authorization = `Bearer ${accessToken}`;
    if (accountId) headers['chatgpt-account-id'] = accountId;
  } else {
    const auth = resolveAuthorization(env.OPENAI_AUTH_MODE, env.OPENAI_API_KEY, env.OPENAI_ACCESS_TOKEN);
    if (auth) headers.Authorization = auth;
  }

  if (config.provider === 'openrouter') {
    // OpenRouter attribution headers. X-Title is the official name; the spec
    // also names X-OpenRouter-Title — sending both is harmless.
    if (env.OPENROUTER_SITE_URL) headers['HTTP-Referer'] = env.OPENROUTER_SITE_URL;
    if (env.OPENROUTER_APP_TITLE) {
      headers['X-Title'] = env.OPENROUTER_APP_TITLE;
      headers['X-OpenRouter-Title'] = env.OPENROUTER_APP_TITLE;
    }
  }

  // Explicit extra headers win, so operators can override anything above.
  Object.assign(headers, parseExtraHeaders(env.OPENAI_EXTRA_HEADERS));
  return headers;
}

/** 429 and 5xx are worth retrying; everything else is a hard failure. Pure. */
export function isRetriableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/** Exponential backoff with a ceiling. Pure. */
export function backoffMs(attempt: number, baseDelayMs = 300): number {
  return Math.min(baseDelayMs * 2 ** attempt, 8000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** HTTP failure with the status preserved, so callers can decide on fallback. */
export class LlmHttpError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(`${path} failed: ${status}`);
    this.name = 'LlmHttpError';
  }
}

async function requestWithRetry(
  path: string,
  body: unknown,
  options: LlmRequestOptions = {},
  kind: LlmCallKind = 'chat',
): Promise<any> {
  const doFetch = (options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)) as FetchLike;
  const retries = options.retries ?? llmMaxRetries();
  const timeoutMs = options.timeoutMs ?? llmTimeoutMs();
  const baseDelayMs = options.baseDelayMs;
  const url = `${getLlmProviderConfig(kind).baseUrl.replace(/\/$/, '')}${path}`;
  const init = { method: 'POST', headers: await buildHeaders(kind), body: JSON.stringify(body) } as any;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await doFetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      // Network error / timeout abort — retry if attempts remain.
      lastError = error;
      if (attempt < retries) {
        await sleep(backoffMs(attempt, baseDelayMs));
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }

    if (response.ok) return response.json();
    // Retry only transient HTTP statuses; a 4xx (e.g. 400/401) fails fast.
    if (isRetriableStatus(response.status) && attempt < retries) {
      await sleep(backoffMs(attempt, baseDelayMs));
      continue;
    }
    throw new LlmHttpError(path, response.status);
  }
  throw lastError instanceof Error ? lastError : new Error(`${path} failed`);
}

/**
 * Ordered list of models to try: primary first, then fallbacks (deduped).
 * A non-empty allowlist removes anything outside it — a fallback can never
 * silently route to an unlisted model. Pure.
 */
export function buildModelChain(primary: string, fallbacks: string[], allowlist: string[]): string[] {
  const chain = [primary, ...fallbacks.filter((model) => model && model !== primary)];
  if (allowlist.length === 0) return chain;
  return chain.filter((model) => allowlist.includes(model));
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionBody {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  response_format?: { type: string };
}

/**
 * POST /chat/completions and return the assistant message content (string).
 * On transient failure of the primary model (429/5xx/network after retries),
 * walks the LLM_FALLBACK_MODELS chain; hard 4xx errors fail fast without
 * fallback (they are config problems, not availability problems).
 */
export async function llmChat(body: ChatCompletionBody, options?: LlmRequestOptions): Promise<string> {
  const chain = buildModelChain(body.model, llmFallbackModels(), llmModelAllowlist());
  if (chain.length === 0) {
    throw new Error(
      `LLM model "${body.model}" is not in LLM_MODEL_ALLOWLIST — refusing to call an unlisted model`,
    );
  }

  let lastError: unknown;
  for (let index = 0; index < chain.length; index += 1) {
    const model = chain[index];
    try {
      const data = await requestWithRetry('/chat/completions', { ...body, model }, options, 'chat');
      return String(data?.choices?.[0]?.message?.content ?? '');
    } catch (error) {
      lastError = error;
      if (error instanceof LlmHttpError && !isRetriableStatus(error.status)) throw error;
      if (index < chain.length - 1) {
        logger.warn(
          { model, nextModel: chain[index + 1], status: error instanceof LlmHttpError ? error.status : undefined },
          'LLM model failed after retries — trying fallback model',
        );
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('/chat/completions failed');
}

/** POST /embeddings and return one vector (or null) per input, in order. */
export async function llmEmbeddings(
  input: string[],
  options?: LlmRequestOptions,
): Promise<Array<number[] | null>> {
  const data = await requestWithRetry('/embeddings', { model: env.EMBEDDING_MODEL, input }, options, 'embedding');
  return input.map((_, index) => {
    const embedding = data?.data?.[index]?.embedding;
    return Array.isArray(embedding) ? embedding : null;
  });
}
