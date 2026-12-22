// Cloudflare Access is the only sign-in. Access puts a signed JWT on every request it lets through
// (header `Cf-Access-Jwt-Assertion`, cookie `CF_Authorization`). It is verified here rather than
// trusted, so reaching the Worker by a route that Access does not cover gets nothing.

import type { Env } from './env';

export interface AccessUser {
  /** Stable Access user id (or the client id of a service token). */
  id: string;
  name: string;
  email: string;
}

export class AuthError extends Error {
  readonly status: 401 | 503;

  constructor(status: 401 | 503, message: string) {
    super(message);
    this.status = status;
  }
}

interface Jwk extends JsonWebKey {
  kid: string;
}

interface Claims {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  sub?: string;
  email?: string;
  name?: string;
  common_name?: string;
  custom?: Record<string, unknown>;
}

const KEYS_TTL_MS = 60 * 60 * 1000;
const NAME_TTL_MS = 10 * 60 * 1000;
let keyCache: { issuer: string; fetchedAt: number; keys: Map<string, CryptoKey> } | null = null;
const nameCache = new Map<string, { name: string; at: number }>();

/** Accepts "myteam", "myteam.cloudflareaccess.com" or a full URL. */
function issuerOf(teamDomain: string): string {
  const value = teamDomain.trim().replace(/\/+$/, '');
  if (/^https?:\/\//.test(value)) return value;
  return `https://${value.includes('.') ? value : `${value}.cloudflareaccess.com`}`;
}

function decodeSegment(segment: string): Uint8Array {
  const binary = atob(segment.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function signingKeys(issuer: string, forceRefresh: boolean): Promise<Map<string, CryptoKey>> {
  if (!forceRefresh && keyCache && keyCache.issuer === issuer && Date.now() - keyCache.fetchedAt < KEYS_TTL_MS) {
    return keyCache.keys;
  }
  const res = await fetch(`${issuer}/cdn-cgi/access/certs`);
  if (!res.ok) throw new AuthError(503, `Cloudflare Access の公開鍵を取得できませんでした (${res.status})`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  const imported = new Map<string, CryptoKey>();
  for (const jwk of keys ?? []) {
    imported.set(
      jwk.kid,
      await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']),
    );
  }
  keyCache = { issuer, fetchedAt: Date.now(), keys: imported };
  return imported;
}

function tokenFrom(request: Request): string | null {
  const header = request.headers.get('cf-access-jwt-assertion');
  if (header) return header;
  const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return cookie ? cookie[1] : null;
}

async function verify(token: string, issuer: string, audience: string): Promise<Claims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError(401, 'トークンの形式が不正です');
  let header: { alg?: string; kid?: string };
  let claims: Claims;
  try {
    header = JSON.parse(new TextDecoder().decode(decodeSegment(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(decodeSegment(parts[1])));
  } catch {
    throw new AuthError(401, 'トークンの形式が不正です');
  }
  if (header.alg !== 'RS256' || !header.kid) throw new AuthError(401, '対応していない署名方式です');

  // Access rotates its keys; an unknown key id is worth one fresh look before giving up.
  let key = (await signingKeys(issuer, false)).get(header.kid);
  if (!key) key = (await signingKeys(issuer, true)).get(header.kid);
  if (!key) throw new AuthError(401, '署名鍵が見つかりません');

  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    decodeSegment(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new AuthError(401, '署名が正しくありません');

  const now = Date.now() / 1000;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(audience)) throw new AuthError(401, 'このアプリケーション向けのトークンではありません');
  if (claims.iss !== issuer) throw new AuthError(401, '発行元が一致しません');
  if (typeof claims.exp !== 'number' || claims.exp < now) throw new AuthError(401, 'トークンの有効期限が切れています');
  if (typeof claims.nbf === 'number' && claims.nbf > now + 60) throw new AuthError(401, 'トークンはまだ有効ではありません');
  return claims;
}

/**
 * The application token only carries the e-mail address. The display name the identity provider
 * reported lives in the Access session, which the team domain returns for a valid token.
 */
async function lookupName(token: string, issuer: string): Promise<string | null> {
  try {
    const res = await fetch(`${issuer}/cdn-cgi/access/get-identity`, { headers: { cookie: `CF_Authorization=${token}` } });
    if (!res.ok) return null;
    const identity = (await res.json()) as { name?: unknown };
    return typeof identity.name === 'string' && identity.name.trim() ? identity.name.trim() : null;
  } catch {
    return null;
  }
}

/** Verify the request's Access token and work out who is asking. Throws AuthError otherwise. */
export async function authenticate(request: Request, env: Env): Promise<AccessUser> {
  if (env.AUTH_DISABLED === 'true') return { id: 'dev', name: 'ローカル開発', email: 'dev@localhost' };
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    throw new AuthError(503, 'Cloudflare Access が未設定です。ACCESS_TEAM_DOMAIN と ACCESS_AUD を設定してください。');
  }
  const token = tokenFrom(request);
  if (!token) throw new AuthError(401, 'Cloudflare Access でのログインが必要です');
  const issuer = issuerOf(env.ACCESS_TEAM_DOMAIN);
  const claims = await verify(token, issuer, env.ACCESS_AUD);

  const email = typeof claims.email === 'string' ? claims.email : '';
  const id = claims.sub || email || claims.common_name || 'unknown';
  const fromToken = [claims.name, claims.custom?.name].find((v): v is string => typeof v === 'string' && v.trim() !== '');

  let name = fromToken?.trim();
  if (!name && email) {
    const cached = nameCache.get(id);
    if (cached && Date.now() - cached.at < NAME_TTL_MS) {
      name = cached.name;
    } else {
      name = (await lookupName(token, issuer)) ?? email.split('@')[0];
      if (nameCache.size > 2000) nameCache.clear();
      nameCache.set(id, { name, at: Date.now() });
    }
  }
  // Service tokens have neither a name nor an e-mail, only the client id.
  return { id, name: (name || claims.common_name || 'unknown').slice(0, 80), email };
}
