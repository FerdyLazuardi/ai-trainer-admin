// src/pages/api/auth/request-access.ts
import type { APIRoute } from 'astro';
import { AUTH_SECRET, SUPER_ADMIN_EMAILS } from 'astro:env/server';
import { verifySession, signSession, resolveAuthSecret, SESSION_COOKIE_NAME, SESSION_MAX_AGE_SEC } from '../../../lib/auth';
import { getUser, saveUser } from '../../../lib/kv';

export const POST: APIRoute = async ({ url, cookies, locals }) => {
  const authSecret = resolveAuthSecret(AUTH_SECRET);
  const superAdmins = SUPER_ADMIN_EMAILS || (process.env.SUPER_ADMIN_EMAILS ?? 'ferdy.lazuardi@amartha.com,anggit.furqon@amartha.com');

  const cookieVal = cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySession(cookieVal, authSecret);

  if (!session || !session.email) {
    return new Response(JSON.stringify({ error: 'Unauthorized: Session missing or invalid' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const email = session.email.toLowerCase().trim();

  // Check current status in KV (admin might have approved already)
  let userRecord = await getUser(locals, email, superAdmins);

  if (!userRecord) {
    userRecord = {
      email,
      name: session.name || email.split('@')[0],
      picture: session.picture || '',
      role: 'MEMBER',
      status: 'PENDING',
      requestedAt: new Date().toISOString(),
    };
    await saveUser(locals, userRecord);
  } else if (userRecord.status === 'APPROVED') {
    // Re-sign session cookie with approved status
    const newSessionToken = await signSession(
      {
        email,
        name: userRecord.name,
        picture: userRecord.picture,
        role: userRecord.role,
        status: 'APPROVED',
      },
      authSecret,
      SESSION_MAX_AGE_SEC
    );

    cookies.set(SESSION_COOKIE_NAME, newSessionToken, {
      path: '/',
      httpOnly: true,
      secure: url.protocol === 'https:',
      sameSite: 'lax',
      maxAge: SESSION_MAX_AGE_SEC,
    });

    return new Response(JSON.stringify({ ok: true, status: 'APPROVED' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ ok: true, status: userRecord.status }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
