// src/pages/api/auth/login.ts
import type { APIRoute } from 'astro';
import { GOOGLE_CLIENT_ID, AUTH_SECRET } from 'astro:env/server';
import {
  OAUTH_STATE_COOKIE_NAME,
  generateRandomToken,
  resolveAuthSecret,
} from '../../../lib/auth';

export const GET: APIRoute = async ({ url, cookies, redirect }) => {
  const clientId = GOOGLE_CLIENT_ID || (process.env.GOOGLE_CLIENT_ID ?? '');
  const authSecret = resolveAuthSecret(AUTH_SECRET);

  if (!clientId || !authSecret) {
    return redirect('/login?error=missing_credentials');
  }

  const state = generateRandomToken(32);
  cookies.set(OAUTH_STATE_COOKIE_NAME, state, {
    path: '/api/auth/callback',
    httpOnly: true,
    secure: url.protocol === 'https:',
    sameSite: 'lax',
    maxAge: 600, // 10 minutes
  });

  const redirectUri = `${url.origin}/api/auth/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    hd: 'amartha.com',
    prompt: 'select_account',
    access_type: 'online',
    state,
  });

  return redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
};
