import { createHash, randomBytes } from 'node:crypto';

/**
 * Standards-based OAuth 2.0 Authorization-Code + PKCE (RFC 6749 / RFC 7636)
 * helpers. These are provider-agnostic and correct on their own; the OpenAI /
 * Codex-specific endpoints, client id and scopes are supplied by the caller
 * (from env, with documented-but-unofficial defaults).
 *
 * Pure and side-effect-free apart from crypto-random generation, so the URL /
 * parsing / JWT logic is unit tested.
 */

export function base64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

/** RFC 7636 S256: challenge = base64url(sha256(verifier)). */
export function generatePkce(verifierBytes?: Buffer): Pkce {
  const verifier = base64url(verifierBytes ?? randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function randomState(): string {
  return base64url(randomBytes(16));
}

export interface AuthorizeUrlParams {
  authorizeUrl: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  challenge: string;
  state: string;
}

export function buildAuthorizeUrl(params: AuthorizeUrlParams): string {
  const url = new URL(params.authorizeUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', params.scope);
  url.searchParams.set('code_challenge', params.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export interface CallbackParams {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

/** Parse the query of the redirect callback URL (path portion is enough). */
export function parseCallbackUrl(rawUrl: string): CallbackParams {
  const url = new URL(rawUrl, 'http://localhost');
  return {
    code: url.searchParams.get('code') ?? undefined,
    state: url.searchParams.get('state') ?? undefined,
    error: url.searchParams.get('error') ?? undefined,
    errorDescription: url.searchParams.get('error_description') ?? undefined,
  };
}

/** Body for the authorization_code → token exchange (x-www-form-urlencoded). */
export function buildTokenExchangeBody(params: {
  code: string;
  redirectUri: string;
  clientId: string;
  verifier: string;
}): string {
  return new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.verifier,
  }).toString();
}

/** Body for the refresh_token grant (x-www-form-urlencoded). */
export function buildRefreshBody(params: { refreshToken: string; clientId: string; scope?: string }): string {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
    client_id: params.clientId,
  });
  if (params.scope) body.set('scope', params.scope);
  return body.toString();
}

/** Decode a JWT payload WITHOUT verifying its signature (only to read exp / account id). */
export function decodeJwtClaims(jwt: string): Record<string, any> | null {
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const claims = JSON.parse(json);
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

/** Best-effort extraction of the ChatGPT/OpenAI account id from id_token claims. */
export function extractAccountId(claims: Record<string, any> | null): string | null {
  if (!claims) return null;
  const authClaim = claims['https://api.openai.com/auth'];
  return (
    authClaim?.chatgpt_account_id ??
    authClaim?.account_id ??
    claims.chatgpt_account_id ??
    claims.account_id ??
    null
  );
}

export interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  token_type?: string;
  scope?: string;
  expires_in?: number;
}

export interface NormalizedTokens {
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  accountId: string | null;
  tokenType: string | null;
  scope: string | null;
  /** Absolute expiry in epoch seconds, or null when the response gave no expiry. */
  expiresAtSec: number | null;
}

/** Turn a raw token endpoint response into our normalized shape. Pure. */
export function normalizeTokenResponse(
  response: TokenResponse,
  nowSec: number,
  previous?: Partial<NormalizedTokens>,
): NormalizedTokens {
  if (!response.access_token) throw new Error('Token response has no access_token');
  const idToken = response.id_token ?? previous?.idToken ?? null;
  const accountId = extractAccountId(idToken ? decodeJwtClaims(idToken) : null) ?? previous?.accountId ?? null;
  return {
    accessToken: response.access_token,
    // A refresh response may omit refresh_token — keep the previous one.
    refreshToken: response.refresh_token ?? previous?.refreshToken ?? null,
    idToken,
    accountId,
    tokenType: response.token_type ?? previous?.tokenType ?? null,
    scope: response.scope ?? previous?.scope ?? null,
    expiresAtSec: typeof response.expires_in === 'number' ? nowSec + response.expires_in : null,
  };
}
