// src/middleware.ts
import { defineMiddleware } from 'astro:middleware';
import { AUTH_SECRET, SUPER_ADMIN_EMAILS } from 'astro:env/server';
import { verifySession, resolveAuthSecret, SESSION_COOKIE_NAME } from './lib/auth';
import { getUser } from './lib/kv';

const PUBLIC_ROUTES = new Set([
  '/login',
  '/pending-access',
  '/api/auth/login',
  '/api/auth/callback',
  '/api/auth/logout',
  '/api/auth/request-access',
]);

const PUBLIC_ASSETS = new Set([
  '/amartha.svg',
  '/apple-touch-icon.png',
  '/favicon-32x32.png',
  '/favicon.ico',
  '/favicon.png',
  '/favicon.svg',
]);

const ADMIN_API_PREFIXES = [
  '/api/sync',
  '/api/parse',
  '/api/courses/sync',
  '/api/courses/schedule',
  '/api/history/sync',
  '/api/history/schedule',
  '/api/schedule',
  '/api/moodle-sync',
  '/api/standardize',
  '/api/auth/users',
  '/api/auth/approve',
];

function applySecurityHeaders(res: Response): Response {
  const setHeaders = (headers: Headers) => {
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    headers.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.sheetjs.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https: data: blob:; connect-src 'self' https://open.er-api.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    );
  };

  try {
    setHeaders(res.headers);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    setHeaders(headers);
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
}

export const onRequest = defineMiddleware(async ({ request, url, cookies, redirect, locals }, next) => {
  const pathname = url.pathname;
  const authSecret = resolveAuthSecret(AUTH_SECRET);
  const superAdmins =
    SUPER_ADMIN_EMAILS ||
    (process.env.SUPER_ADMIN_EMAILS ?? 'ferdy.lazuardi@amartha.com,anggit.furqon@amartha.com');

  // 0. CSRF Origin / Sec-Fetch-Site verification for all mutating API calls
  if (
    pathname.startsWith('/api/') &&
    (request.method === 'POST' ||
      request.method === 'PUT' ||
      request.method === 'PATCH' ||
      request.method === 'DELETE')
  ) {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) {
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Forbidden: Cross-origin request rejected' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    if (!origin) {
      const fetchSite = request.headers.get('sec-fetch-site');
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        return applySecurityHeaders(
          new Response(JSON.stringify({ error: 'Forbidden: Cross-site request rejected' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
    }
  }

  // 1. Allow static assets and public routes
  if (
    pathname.startsWith('/_astro/') ||
    PUBLIC_ASSETS.has(pathname) ||
    PUBLIC_ROUTES.has(pathname)
  ) {
    // If authenticated & still approved in KV tries to visit /login or /pending-access, redirect to /
    if (pathname === '/login' || pathname === '/pending-access') {
      const cookieVal = cookies.get(SESSION_COOKIE_NAME)?.value;
      const session = await verifySession(cookieVal, authSecret);
      if (session) {
        const liveRecord = await getUser(locals, session.email, superAdmins);
        if (liveRecord && liveRecord.status === 'APPROVED') {
          return applySecurityHeaders(redirect('/'));
        }
      }
    }
    return applySecurityHeaders(await next());
  }

  // 2. Verify Session Cookie
  const cookieVal = cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySession(cookieVal, authSecret);

  if (!session) {
    if (pathname.startsWith('/api/')) {
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Unauthorized: Authentication required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    return applySecurityHeaders(redirect('/login'));
  }

  // 3. Re-validate live status & role against KV so revoke/demote takes effect immediately
  const liveRecord = await getUser(locals, session.email, superAdmins);
  if (!liveRecord) {
    cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
    if (pathname.startsWith('/api/')) {
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Unauthorized: Account access revoked' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    return applySecurityHeaders(redirect('/login?error=session_revoked'));
  }

  const effectiveSession = {
    ...session,
    role: liveRecord.role,
    status: liveRecord.status,
  };

  if (effectiveSession.status !== 'APPROVED') {
    if (pathname.startsWith('/api/')) {
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Forbidden: Account approval pending or declined' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
    return applySecurityHeaders(redirect('/pending-access'));
  }

  // 4. Role-based access control: ADMIN required for admin/ingestion prefixes and all non-GET API mutations
  if (effectiveSession.role !== 'ADMIN' && pathname.startsWith('/api/')) {
    const isAdminApi = ADMIN_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
    const isMutatingMethod = request.method !== 'GET' && request.method !== 'HEAD';
    if (isAdminApi || isMutatingMethod) {
      return applySecurityHeaders(
        new Response(JSON.stringify({ error: 'Forbidden: Operation restricted to administrators' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
  }

  // 5. Attach live-verified user to locals
  (locals as any).user = effectiveSession;

  return applySecurityHeaders(await next());
});
