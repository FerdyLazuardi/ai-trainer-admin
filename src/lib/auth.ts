// src/lib/auth.ts
// Native Web Crypto session management (zero third-party dependencies)

export interface SessionUser {
  email: string;
  name: string;
  picture?: string;
  role: 'ADMIN' | 'MEMBER';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  exp: number; // Expiry epoch timestamp in seconds
}

export const SESSION_COOKIE_NAME = 'cag_session';
export const OAUTH_STATE_COOKIE_NAME = 'cag_oauth_state';
export const SESSION_MAX_AGE_SEC = 24 * 3600; // 24 hours

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlEncodeUtf8(str: string): string {
  return bytesToBase64Url(encoder.encode(str));
}

function base64UrlDecodeUtf8(str: string): string {
  return decoder.decode(base64UrlToBytes(str));
}

/**
 * Resolve AUTH_SECRET from Astro env or process.env without any hardcoded fallback.
 */
export function resolveAuthSecret(configuredSecret?: string): string {
  const fromAstro = typeof configuredSecret === 'string' ? configuredSecret.trim() : '';
  if (fromAstro) return fromAstro;
  const fromProcess =
    typeof process !== 'undefined' && typeof process.env?.AUTH_SECRET === 'string'
      ? process.env.AUTH_SECRET.trim()
      : '';
  return fromProcess;
}

/**
 * Generate a cryptographically secure random URL-safe token (e.g., OAuth state).
 */
export function generateRandomToken(byteLength: number = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Constant-time string comparison for secrets / OAuth state tokens.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  if (bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

/**
 * Sign user payload into a tamper-proof session token: `${base64payload}.${signature}`
 */
export async function signSession(
  user: Omit<SessionUser, 'exp'>,
  secret: string,
  maxAgeSec: number = SESSION_MAX_AGE_SEC
): Promise<string> {
  if (!secret) {
    throw new Error('AUTH_SECRET is not configured');
  }

  const payload: SessionUser = {
    ...user,
    exp: Math.floor(Date.now() / 1000) + maxAgeSec,
  };

  const payloadB64 = base64UrlEncodeUtf8(JSON.stringify(payload));
  const key = await getHmacKey(secret);
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));

  return `${payloadB64}.${sigB64}`;
}

/**
 * Verify and decode session token. Returns null if invalid, missing exp, or expired.
 */
export async function verifySession(token: string | undefined, secret: string): Promise<SessionUser | null> {
  if (!secret || !token) return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await getHmacKey(secret);
    const sigArray = base64UrlToBytes(sigB64);

    const isValid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigArray as BufferSource,
      encoder.encode(payloadB64)
    );
    if (!isValid) return null;

    const payloadJson = base64UrlDecodeUtf8(payloadB64);
    const session = JSON.parse(payloadJson) as Partial<SessionUser>;

    if (
      typeof session.email !== 'string' ||
      !session.email ||
      (session.role !== 'ADMIN' && session.role !== 'MEMBER') ||
      (session.status !== 'PENDING' && session.status !== 'APPROVED' && session.status !== 'REJECTED')
    ) {
      return null;
    }

    // Require valid, non-expired numeric expiration timestamp
    if (
      typeof session.exp !== 'number' ||
      !Number.isFinite(session.exp) ||
      session.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    return {
      email: session.email,
      name: typeof session.name === 'string' ? session.name : session.email.split('@')[0],
      picture: typeof session.picture === 'string' ? session.picture : '',
      role: session.role,
      status: session.status,
      exp: session.exp,
    };
  } catch {
    return null;
  }
}
