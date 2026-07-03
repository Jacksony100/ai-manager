import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';

/**
 * Boot smoke test: registering all route plugins must not raise a fastify error
 * (e.g. FST_ERR_DUPLICATED_ROUTE). No test previously booted the full app, so a
 * duplicate GET /admin/payments crash-looped the server on deploy. `app.ready()`
 * loads every plugin/route without connecting to the DB, so this catches route
 * collisions and plugin registration errors in CI.
 */
describe('app boot', () => {
  it('buildApp().ready() resolves without duplicate routes or plugin errors', async () => {
    const app = buildApp();
    try {
      await expect(app.ready()).resolves.toBeDefined();
    } finally {
      await app.close();
    }
  });
});
