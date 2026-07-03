import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env';

const LoginSchema = z.object({ username: z.string(), password: z.string() });

/** Constant-time string compare to avoid leaking length/prefix via timing. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Unauthenticated login endpoint for the admin panel. Checks username+password
 * against ADMIN_USER/ADMIN_PASSWORD and, on success, returns ADMIN_API_TOKEN —
 * which the panel then uses as the bearer for every other /admin/* call. Kept in
 * its own plugin so it is NOT behind the requireAdminToken preHandler.
 */
export async function adminLoginRoutes(app: FastifyInstance): Promise<void> {
  app.post('/admin/login', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!env.ADMIN_API_TOKEN || !env.ADMIN_PASSWORD) {
      return reply.code(503).send({ ok: false, error: 'ADMIN_PASSWORD / ADMIN_API_TOKEN не заданы на сервере' });
    }
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: 'bad request' });

    const okUser = safeEqual(parsed.data.username, env.ADMIN_USER);
    const okPass = safeEqual(parsed.data.password, env.ADMIN_PASSWORD);
    if (!okUser || !okPass) {
      return reply.code(401).send({ ok: false, error: 'Неверный логин или пароль' });
    }
    return { ok: true, token: env.ADMIN_API_TOKEN };
  });
}
