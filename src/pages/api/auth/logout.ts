// src/pages/api/auth/logout.ts
import type { APIRoute } from 'astro';
import { SESSION_COOKIE_NAME } from '../../../lib/auth';

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  cookies.delete(SESSION_COOKIE_NAME, { path: '/' });

  const accept = request.headers.get('accept') || '';
  if (accept.includes('text/html')) {
    return redirect('/login?logout=1', 303);
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
