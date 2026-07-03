import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import type { NormalizedTokens } from './oauth';

/**
 * Persistence for the OAuth token set (single row, provider='openai').
 * Secret fields are encrypted at rest with AES-256-GCM when OAUTH_TOKEN_ENC_KEY
 * is set; otherwise stored plaintext (development only) with a warning.
 *
 * On-disk/db format for a secret: `gcm.<iv>.<tag>.<ciphertext>` (base64 parts),
 * or `plain.<value>` when no key is configured. The pure encrypt/decrypt helpers
 * take the key explicitly so they can be unit tested.
 */
const PROVIDER = 'openai';

/** Derive a stable 32-byte key from any passphrase/hex/base64 input. */
export function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['gcm', iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join('.');
}

export function decryptSecret(payload: string, key: Buffer): string {
  const [scheme, ivB64, tagB64, ctB64] = payload.split('.');
  if (scheme !== 'gcm' || !ivB64 || !tagB64 || !ctB64) throw new Error('malformed encrypted secret');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
}

function keyOrNull(): Buffer | null {
  return env.OAUTH_TOKEN_ENC_KEY ? deriveKey(env.OAUTH_TOKEN_ENC_KEY) : null;
}

function protect(value: string): string {
  const key = keyOrNull();
  return key ? encryptSecret(value, key) : `plain.${value}`;
}

function reveal(value: string): string {
  if (value.startsWith('plain.')) return value.slice('plain.'.length);
  const key = keyOrNull();
  if (!key) throw new Error('OAUTH_TOKEN_ENC_KEY required to decrypt stored token');
  return decryptSecret(value, key);
}

export async function saveTokens(tokens: NormalizedTokens): Promise<void> {
  if (!keyOrNull() && env.NODE_ENV === 'production') {
    logger.warn('OAuth tokens stored WITHOUT encryption — set OAUTH_TOKEN_ENC_KEY in production');
  }
  const data = {
    accessToken: protect(tokens.accessToken),
    refreshToken: tokens.refreshToken ? protect(tokens.refreshToken) : null,
    idToken: tokens.idToken ? protect(tokens.idToken) : null,
    accountId: tokens.accountId,
    tokenType: tokens.tokenType,
    scope: tokens.scope,
    expiresAt: tokens.expiresAtSec ? new Date(tokens.expiresAtSec * 1000) : null,
  };
  await prisma.oAuthToken.upsert({
    where: { provider: PROVIDER },
    create: { provider: PROVIDER, ...data },
    update: data,
  });
}

export async function loadTokens(): Promise<NormalizedTokens | null> {
  const row = await prisma.oAuthToken.findUnique({ where: { provider: PROVIDER } });
  if (!row) return null;
  try {
    return {
      accessToken: reveal(row.accessToken),
      refreshToken: row.refreshToken ? reveal(row.refreshToken) : null,
      idToken: row.idToken ? reveal(row.idToken) : null,
      accountId: row.accountId,
      tokenType: row.tokenType,
      scope: row.scope,
      expiresAtSec: row.expiresAt ? Math.floor(row.expiresAt.getTime() / 1000) : null,
    };
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'failed to decrypt stored OAuth token');
    return null;
  }
}
