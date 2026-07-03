import type { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env';

/**
 * Shared bearer-token auth for every /admin/* route group. Extracted so
 * adminRoutes.ts and adminDashboardRoutes.ts (and any future admin route
 * file) enforce identically — one place to change if auth ever evolves
 * beyond a single shared token.
 */
export function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim();
}

export async function requireAdminToken(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!env.ADMIN_API_TOKEN) {
    await reply.code(503).send({ ok: false, error: 'ADMIN_API_TOKEN is not set' });
    return;
  }
  if (bearerToken(req) !== env.ADMIN_API_TOKEN) {
    await reply.code(401).send({ ok: false, error: 'unauthorized' });
  }
}
