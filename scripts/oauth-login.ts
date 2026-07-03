/**
 * "Sign in with ChatGPT" — one-time OAuth2 Authorization-Code + PKCE login.
 * Opens the provider's consent page, catches the redirect on a local callback
 * server, exchanges the code for tokens, and stores them (encrypted when
 * OAUTH_TOKEN_ENC_KEY is set) in the OAuthToken table. Runtime auto-refreshes.
 *
 * Prereqs: run the DB migration first (npm run prisma:deploy). Configure
 * OAUTH_* in .env.local — the defaults are UNOFFICIAL Codex CLI values; verify
 * OAUTH_CLIENT_ID / OAUTH_AUTHORIZE_URL / OAUTH_TOKEN_URL for your setup.
 *
 * Usage: npm run oauth:login
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { env } from '../src/config/env';
import {
  buildAuthorizeUrl,
  buildTokenExchangeBody,
  generatePkce,
  normalizeTokenResponse,
  parseCallbackUrl,
  randomState,
  type TokenResponse,
} from '../src/agent/oauth';
import { saveTokens } from '../src/agent/oauthStore';
import { prisma } from '../src/db/prisma';

const TIMEOUT_MS = 5 * 60 * 1000;

function openBrowser(url: string): void {
  const platform = process.platform;
  const [cmd, args] =
    platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch {
    // Non-fatal: the URL is printed for manual opening.
  }
}

async function exchangeCode(code: string, redirectUri: string, verifier: string): Promise<TokenResponse> {
  const response = await fetch(env.OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: buildTokenExchangeBody({ code, redirectUri, clientId: env.OAUTH_CLIENT_ID, verifier }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Token exchange failed: ${response.status} ${text}`);
  return JSON.parse(text) as TokenResponse;
}

async function main(): Promise<void> {
  const { verifier, challenge } = generatePkce();
  const state = randomState();
  const redirectUri = `http://localhost:${env.OAUTH_REDIRECT_PORT}${env.OAUTH_REDIRECT_PATH}`;
  const authorizeUrl = buildAuthorizeUrl({
    authorizeUrl: env.OAUTH_AUTHORIZE_URL,
    clientId: env.OAUTH_CLIENT_ID,
    redirectUri,
    scope: env.OAUTH_SCOPE,
    challenge,
    state,
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('Login timed out (5 min)'));
    }, TIMEOUT_MS);

    const server = createServer(async (req, res) => {
      if (!req.url || !req.url.startsWith(env.OAUTH_REDIRECT_PATH)) {
        res.writeHead(404).end('not found');
        return;
      }
      const params = parseCallbackUrl(req.url);
      try {
        if (params.error) throw new Error(`${params.error}: ${params.errorDescription ?? ''}`);
        if (!params.code) throw new Error('no authorization code in callback');
        if (params.state !== state) throw new Error('state mismatch (possible CSRF) — aborting');

        const tokenResponse = await exchangeCode(params.code, redirectUri, verifier);
        const tokens = normalizeTokenResponse(tokenResponse, Math.floor(Date.now() / 1000));
        await saveTokens(tokens);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          '<h2>Готово ✅</h2><p>Токен сохранён. Можно закрыть вкладку и вернуться в терминал.</p>',
        );
        clearTimeout(timer);
        server.close();
        console.log(
          `\n[oauth] Токен сохранён. account_id=${tokens.accountId ?? '—'}, ` +
            `refresh_token=${tokens.refreshToken ? 'есть' : 'нет'}, ` +
            `expires_in=${tokens.expiresAtSec ? `${tokens.expiresAtSec - Math.floor(Date.now() / 1000)}s` : '—'}`,
        );
        if (!tokens.refreshToken) {
          console.warn('[oauth] ВНИМАНИЕ: refresh_token не выдан — проверь, что в OAUTH_SCOPE есть offline_access.');
        }
        if (!env.OAUTH_TOKEN_ENC_KEY) {
          console.warn('[oauth] ВНИМАНИЕ: OAUTH_TOKEN_ENC_KEY не задан — токен хранится в БД без шифрования.');
        }
        resolve();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Full detail goes to the operator's terminal only; the browser gets a
        // generic message so an upstream error body is never echoed into the page.
        console.error(`[oauth] login failed: ${message}`);
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end(
          'Login error — подробности в терминале.',
        );
        clearTimeout(timer);
        server.close();
        reject(error);
      }
    });

    server.listen(env.OAUTH_REDIRECT_PORT, '127.0.0.1', () => {
      console.log('Sign in with ChatGPT');
      console.log('=====================');
      console.log(`Callback: ${redirectUri}`);
      console.log('Открой ссылку в браузере (если не открылась автоматически):\n');
      console.log(authorizeUrl);
      console.log('\nЖду редирект...');
      openBrowser(authorizeUrl);
    });
  });
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
