import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64url,
  buildAuthorizeUrl,
  buildRefreshBody,
  buildTokenExchangeBody,
  decodeJwtClaims,
  extractAccountId,
  generatePkce,
  normalizeTokenResponse,
  parseCallbackUrl,
} from '../src/agent/oauth';
import { decryptSecret, deriveKey, encryptSecret } from '../src/agent/oauthStore';

describe('oauth PKCE + url helpers', () => {
  it('base64url has no +, / or padding', () => {
    const out = base64url(Buffer.from([251, 255, 191, 0]));
    expect(out).not.toMatch(/[+/=]/);
  });

  it('generatePkce derives challenge = base64url(sha256(verifier))', () => {
    const { verifier, challenge } = generatePkce(Buffer.from('0123456789abcdef0123456789abcdef'));
    expect(verifier).toBe(base64url(Buffer.from('0123456789abcdef0123456789abcdef')));
    expect(challenge).toBe(base64url(createHash('sha256').update(verifier).digest()));
  });

  it('buildAuthorizeUrl includes the required OAuth params', () => {
    const url = new URL(
      buildAuthorizeUrl({
        authorizeUrl: 'https://auth.example.com/oauth/authorize',
        clientId: 'client_1',
        redirectUri: 'http://localhost:1455/auth/callback',
        scope: 'openid offline_access',
        challenge: 'chal',
        state: 'st',
      }),
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client_1');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:1455/auth/callback');
  });

  it('parseCallbackUrl reads code/state/error from the query', () => {
    expect(parseCallbackUrl('/auth/callback?code=abc&state=xyz')).toMatchObject({ code: 'abc', state: 'xyz' });
    expect(parseCallbackUrl('/auth/callback?error=access_denied&error_description=no')).toMatchObject({
      error: 'access_denied',
      errorDescription: 'no',
    });
  });

  it('builds form bodies for the two grants', () => {
    expect(buildTokenExchangeBody({ code: 'c', redirectUri: 'r', clientId: 'id', verifier: 'v' })).toContain(
      'grant_type=authorization_code',
    );
    expect(buildRefreshBody({ refreshToken: 'rt', clientId: 'id' })).toContain('grant_type=refresh_token');
  });
});

describe('oauth jwt/token normalization', () => {
  const idToken = `x.${base64url(
    Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc_123' } })),
  )}.sig`;

  it('decodes claims and extracts the account id', () => {
    expect(extractAccountId(decodeJwtClaims(idToken))).toBe('acc_123');
    expect(decodeJwtClaims('garbage')).toBeNull();
    expect(extractAccountId(null)).toBeNull();
  });

  it('normalizes a token response and computes absolute expiry', () => {
    const norm = normalizeTokenResponse(
      { access_token: 'a', refresh_token: 'r', id_token: idToken, expires_in: 3600 },
      1000,
    );
    expect(norm.accessToken).toBe('a');
    expect(norm.expiresAtSec).toBe(4600);
    expect(norm.accountId).toBe('acc_123');
  });

  it('keeps the previous refresh token when a refresh response omits it', () => {
    const norm = normalizeTokenResponse({ access_token: 'a2', expires_in: 60 }, 2000, {
      refreshToken: 'old-refresh',
      accountId: 'acc_123',
    });
    expect(norm.refreshToken).toBe('old-refresh');
    expect(norm.accountId).toBe('acc_123');
  });

  it('throws when there is no access_token', () => {
    expect(() => normalizeTokenResponse({}, 0)).toThrow();
  });
});

describe('oauth token encryption', () => {
  it('roundtrips AES-256-GCM with a derived key', () => {
    const key = deriveKey('super-secret-passphrase');
    const payload = encryptSecret('access-token-value', key);
    expect(payload.startsWith('gcm.')).toBe(true);
    expect(payload).not.toContain('access-token-value');
    expect(decryptSecret(payload, key)).toBe('access-token-value');
  });

  it('fails to decrypt with the wrong key', () => {
    const payload = encryptSecret('secret', deriveKey('key-a'));
    expect(() => decryptSecret(payload, deriveKey('key-b'))).toThrow();
  });
});
