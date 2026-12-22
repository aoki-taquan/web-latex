import { json, type Env } from './env';
import { TEMPLATES as TEMPLATE_IDS, type TemplateId } from '../shared/protocol';

export { ProjectRoom } from './room';
export { LatexCompiler } from './compiler';

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const COOKIE = 'wl_auth';

function newProjectId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

async function authToken(password: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('web-latex:' + password));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  if (!env.ACCESS_PASSWORD) return true;
  const cookie = request.headers.get('cookie') ?? '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]+)`));
  return match !== null && timingSafeEqual(match[1], await authToken(env.ACCESS_PASSWORD));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);

    // Browsers always send Origin on cross-site writes and WebSocket handshakes; refuse foreign ones.
    const origin = request.headers.get('origin');
    if (origin && (request.method !== 'GET' || request.headers.has('upgrade'))) {
      let host = '';
      try {
        host = new URL(origin).host;
      } catch {
        /* "null" or malformed origin */
      }
      if (host !== url.host) return json({ error: 'cross-origin request refused' }, 403);
    }

    if (path === '/api/session') {
      return json({ passwordRequired: Boolean(env.ACCESS_PASSWORD), authorized: await isAuthorized(request, env) });
    }
    if (path === '/api/login' && request.method === 'POST') {
      if (!env.ACCESS_PASSWORD) return json({ ok: true });
      const body = (await request.json().catch(() => ({}))) as { password?: string };
      if (typeof body.password !== 'string' || !timingSafeEqual(await authToken(body.password), await authToken(env.ACCESS_PASSWORD))) {
        return json({ error: 'パスワードが違います' }, 401);
      }
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return json({ ok: true }, 200, {
        'set-cookie': `${COOKIE}=${await authToken(env.ACCESS_PASSWORD)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`,
      });
    }

    if (!(await isAuthorized(request, env))) return json({ error: 'unauthorized' }, 401);

    if (path === '/api/projects' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { name?: string; template?: string };
      const template = (TEMPLATE_IDS as readonly string[]).includes(body.template ?? '')
        ? (body.template as TemplateId)
        : 'ja-lualatex';
      const name = (typeof body.name === 'string' ? body.name.trim() : '').slice(0, 200) || '無題のプロジェクト';
      const id = newProjectId();
      await env.ROOM.get(env.ROOM.idFromName(id)).init(id, name, template);
      return json({ id, name }, 201);
    }

    const m = path.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
    if (m) {
      if (!ID_RE.test(m[1])) return json({ error: 'not found' }, 404);
      return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(request);
    }

    return json({ error: 'not found' }, 404);
  },
} satisfies ExportedHandler<Env>;
