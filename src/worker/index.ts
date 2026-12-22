import { AuthError, authenticate, type AccessUser } from './access';
import { json, type Env } from './env';
import { TEMPLATES as TEMPLATE_IDS, type TemplateId } from '../shared/protocol';

export { ProjectRoom } from './room';
export { LatexCompiler } from './compiler';

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** Header carrying the verified user to the Durable Object; never accepted from the client. */
const USER_HEADER = 'x-wl-user';

function newProjectId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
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

    let user: AccessUser;
    try {
      user = await authenticate(request, env);
    } catch (err) {
      if (err instanceof AuthError) return json({ error: err.message }, err.status);
      throw err;
    }

    if (path === '/api/session') return json({ user });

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
      const forwarded = new Request(request);
      forwarded.headers.set(USER_HEADER, encodeURIComponent(user.name));
      return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(forwarded);
    }

    return json({ error: 'not found' }, 404);
  },
} satisfies ExportedHandler<Env>;
