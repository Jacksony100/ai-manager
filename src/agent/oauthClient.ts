import { env } from '../config/env';
import { logger } from '../utils/logger';
import { buildRefreshBody, normalizeTokenResponse, type NormalizedTokens, type TokenResponse } from './oauth';
import { loadTokens, saveTokens } from './oauthStore';

/**
 * Supplies a valid access token for OPENAI_AUTH_MODE=oauth, refreshing it via
 * the refresh_token grant when it is within OAUTH_REFRESH_LEEWAY_SECONDS of
 * expiry. An in-memory cache avoids a DB read on every LLM call. A concurrent
 * refresh is de-duplicated with a single in-flight promise.
 */
let cache: NormalizedTokens | null = null;
let refreshInFlight: Promise<NormalizedTokens> | null = null;

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function isFresh(tokens: NormalizedTokens): boolean {
  if (!tokens.expiresAtSec) return true; // no expiry info → assume usable
  return tokens.expiresAtSec - env.OAUTH_REFRESH_LEEWAY_SECONDS > nowSec();
}

async function refresh(tokens: NormalizedTokens): Promise<NormalizedTokens> {
  if (!tokens.refreshToken) throw new Error('OAuth token expired and no refresh_token available; run oauth:login');
  // Timeout so a hung token endpoint can't stall the reply worker.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.OPENAI_TIMEOUT_MS);
  let data: TokenResponse;
  try {
    const response = await fetch(env.OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: buildRefreshBody({ refreshToken: tokens.refreshToken, clientId: env.OAUTH_CLIENT_ID, scope: env.OAUTH_SCOPE }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`OAuth refresh failed: ${response.status}`);
    data = (await response.json()) as TokenResponse;
  } finally {
    clearTimeout(timer);
  }
  const next = normalizeTokenResponse(data, nowSec(), tokens);
  await saveTokens(next);
  logger.info({ oauth: { refreshed: true, hasRefresh: Boolean(next.refreshToken) } }, 'oauth token refreshed');
  return next;
}

/** Return a currently-valid access token (+ account id), refreshing if needed. */
export async function getValidAccessToken(): Promise<{ accessToken: string; accountId: string | null }> {
  if (cache && isFresh(cache)) return { accessToken: cache.accessToken, accountId: cache.accountId };

  const loaded = cache ?? (await loadTokens());
  if (!loaded) throw new Error('OAuth: not logged in — run `npm run oauth:login`');

  if (isFresh(loaded)) {
    cache = loaded;
    return { accessToken: loaded.accessToken, accountId: loaded.accountId };
  }

  // Stale → refresh once, coalescing concurrent callers onto one request.
  if (!refreshInFlight) {
    refreshInFlight = refresh(loaded).finally(() => {
      refreshInFlight = null;
    });
  }
  cache = await refreshInFlight;
  return { accessToken: cache.accessToken, accountId: cache.accountId };
}

/** Test/maintenance helper: drop the in-memory token cache. */
export function resetOAuthCache(): void {
  cache = null;
  refreshInFlight = null;
}
