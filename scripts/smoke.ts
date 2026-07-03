/**
 * HTTP-contract smoke test. Requires local DB/Redis only if you post a real
 * business_message; this file checks route wiring and auth behavior.
 *
 *   $env:TELEGRAM_WEBHOOK_SECRET="secret"; $env:ADMIN_API_TOKEN="admin"; npx tsx scripts/smoke.ts
 */
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  process.env.TELEGRAM_WEBHOOK_SECRET ||= 'secret';
  process.env.ADMIN_API_TOKEN ||= 'admin';

  const { buildApp } = await import('../src/app');
  const app = buildApp();
  await app.ready();

  const health = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().status, 'ok');
  console.log('GET /health -> 200 ok');

  const wrongSecret = await app.inject({
    method: 'POST',
    url: '/telegram/webhook',
    headers: { 'x-telegram-bot-api-secret-token': 'nope' },
    payload: { message: { message_id: 1, chat: { id: 1, type: 'private' }, text: 'hi' } },
  });
  assert.equal(wrongSecret.statusCode, 401);
  console.log('POST /telegram/webhook with bad secret -> 401');

  const adminNoToken = await app.inject({ method: 'GET', url: '/admin/leads' });
  assert.equal(adminNoToken.statusCode, 401);
  console.log('GET /admin/leads without bearer -> 401');

  await app.close();
  console.log('SMOKE OK');
}

main().catch((error) => {
  console.error('SMOKE FAILED:', error);
  process.exit(1);
});
