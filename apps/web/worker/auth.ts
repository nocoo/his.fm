import { createRemoteJWKSet, jwtVerify } from 'jose';
import { HttpError, json, readBytes, requireSameOrigin, sha256Hex } from './http';

const accessIssuer = 'https://nocoo.cloudflareaccess.com';
const accessAudience = '41ef6d396f8256e97999ba1d1f11e15f6e7e5e788fce46f54016fd1d9710f726';
const accessKeys = createRemoteJWKSet(new URL(`${accessIssuer}/cdn-cgi/access/certs`));
const localCookie = 'hisfm_local_session';
const sessionLifetime = 60 * 60 * 8;

export const AUTHOR_PROFILE_ENDPOINT = 'https://lizheng.blog/api/authors/profile';
export const MAX_AUTHOR_PROFILE_BYTES = 16 * 1024;
export const AUTHOR_PROFILE_TIMEOUT_MS = 2500;

export interface AuthorProfile {
  name: string | null;
  avatar: string | null;
}
export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type AuthSession = { user: { email: string }; mode: 'local' | 'access' };
export type AdminSession = AuthSession & {
  user: AuthSession['user'] & { name: string | null; avatar: string | null };
};

const EMPTY_PROFILE: AuthorProfile = { name: null, avatar: null };

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const hashEmail = (email: string) => sha256Hex(normalizeEmail(email));

function parseAuthorProfile(data: unknown): AuthorProfile {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return EMPTY_PROFILE;
  const { name, avatar } = data as { name?: unknown; avatar?: unknown };
  const cleanName = typeof name === 'string' && name.trim() ? name.trim() : null;
  let cleanAvatar: string | null = null;
  if (typeof avatar === 'string' && avatar.trim()) {
    try {
      const parsed = new URL(avatar.trim());
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) cleanAvatar = avatar.trim();
    } catch {
      cleanAvatar = null;
    }
  }
  return { name: cleanName, avatar: cleanAvatar };
}

export async function fetchAuthorProfile(email: string, fetchFn: FetchLike = fetch): Promise<AuthorProfile> {
  if (!email.trim()) return EMPTY_PROFILE;
  try {
    const response = await fetchFn(`${AUTHOR_PROFILE_ENDPOINT}?hash=${await hashEmail(email)}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(AUTHOR_PROFILE_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return EMPTY_PROFILE;
    }
    const bytes = await readBytes(response, MAX_AUTHOR_PROFILE_BYTES);
    if (!bytes.byteLength) return EMPTY_PROFILE;
    return parseAuthorProfile(JSON.parse(new TextDecoder('utf-8').decode(bytes)));
  } catch {
    return EMPTY_PROFILE;
  }
}

export async function enrichSession(session: AuthSession, fetchFn?: FetchLike): Promise<AdminSession> {
  const profile = await fetchAuthorProfile(session.user.email, fetchFn);
  return { ...session, user: { ...session.user, name: profile.name, avatar: profile.avatar } };
}

export function isLocal(request: Request, env: Env) {
  return (
    env.ENVIRONMENT === 'local' &&
    ['localhost', '127.0.0.1', '[::1]', 'hisfm.dev.hexly.ai'].includes(new URL(request.url).hostname)
  );
}

function cookieToken(request: Request) {
  return request.headers
    .get('Cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${localCookie}=`))
    ?.slice(localCookie.length + 1);
}

function sessionCookie(request: Request, token: string, maxAge: number) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${localCookie}=${token}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

export async function authenticate(request: Request, env: Env) {
  if (isLocal(request, env)) {
    const token = cookieToken(request);
    if (!token) return null;
    const session = await env.DB.prepare(
      'SELECT token_hash FROM local_sessions WHERE token_hash = ? AND expires_at > ?',
    )
      .bind(await sha256Hex(token), Date.now())
      .first();
    return session ? { user: { email: 'editor@his.fm' }, mode: 'local' as const } : null;
  }
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, accessKeys, {
      issuer: accessIssuer,
      audience: accessAudience,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub', 'email'],
    });
    if (typeof payload.email !== 'string' || !payload.email.trim()) return null;
    return { user: { email: payload.email }, mode: 'access' as const };
  } catch {
    return null;
  }
}

export async function localLogin(request: Request, env: Env) {
  if (!isLocal(request, env)) throw new HttpError(404, '页面不存在');
  requireSameOrigin(request);
  const token = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM local_sessions WHERE expires_at <= ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO local_sessions (token_hash, expires_at) VALUES (?, ?)').bind(
      await sha256Hex(token),
      Date.now() + sessionLifetime * 1000,
    ),
  ]);
  return json({ user: { email: 'editor@his.fm', name: null, avatar: null }, mode: 'local' }, 200, {
    'Set-Cookie': sessionCookie(request, token, sessionLifetime),
  });
}

export async function logout(request: Request, env: Env) {
  requireSameOrigin(request);
  if (isLocal(request, env)) {
    const token = cookieToken(request);
    if (token)
      await env.DB.prepare('DELETE FROM local_sessions WHERE token_hash = ?')
        .bind(await sha256Hex(token))
        .run();
    return json({ redirect: '/admin' }, 200, {
      'Set-Cookie': sessionCookie(request, '', 0),
      'Clear-Site-Data': '"cookies", "storage"',
    });
  }
  return json({ redirect: '/cdn-cgi/access/logout' }, 200, {
    'Clear-Site-Data': '"cookies", "storage"',
  });
}

export function accessLogin() {
  const login = new URL(`${accessIssuer}/cdn-cgi/access/login/his.fm`);
  login.searchParams.set('kid', accessAudience);
  login.searchParams.set('redirect_url', 'https://his.fm/admin');
  return new Response(null, { status: 302, headers: { Location: login.href, 'Cache-Control': 'no-store' } });
}
