// src/pages/api/auth/users.ts
import type { APIRoute } from 'astro';
import { AUTH_SECRET, SUPER_ADMIN_EMAILS } from 'astro:env/server';
import { verifySession, resolveAuthSecret, SESSION_COOKIE_NAME } from '../../../lib/auth';
import { getUser, listAllUsers } from '../../../lib/kv';

export const GET: APIRoute = async ({ cookies, locals }) => {
  const authSecret = resolveAuthSecret(AUTH_SECRET);
  const superAdmins = SUPER_ADMIN_EMAILS || (process.env.SUPER_ADMIN_EMAILS ?? 'ferdy.lazuardi@amartha.com,anggit.furqon@amartha.com');

  const localUser = (locals as any).user;
  const session = localUser || (await verifySession(cookies.get(SESSION_COOKIE_NAME)?.value, authSecret));
  const liveUser = session ? await getUser(locals, session.email, superAdmins) : null;

  if (!session || !liveUser || liveUser.status !== 'APPROVED' || liveUser.role !== 'ADMIN') {
    return new Response(JSON.stringify({ error: 'Forbidden: Admin access required' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const users = await listAllUsers(locals, superAdmins);

  return new Response(JSON.stringify({ users }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
