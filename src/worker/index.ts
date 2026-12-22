import { AuthError, authenticate, type AccessUser } from './access';
import { json, type Env } from './env';
import { TEMPLATES as TEMPLATE_IDS, type TemplateId } from '../shared/protocol';

export { ProjectRoom } from './room';
export { LatexCompiler } from './compiler';
export { UserDirectory } from './directory';

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** Header carrying the verified user to the Durable Object; never accepted from the client. */
const USER_HEADER = 'x-wl-user';

function newProjectId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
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

    // Fetch a public GitHub repository as a ZIP for "create from GitHub". Only that one host is
    // contacted, so this cannot be used to reach anything else from the worker.
    if (path === '/api/import/github' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { repo?: unknown } | null;
      const m = typeof body?.repo === 'string' ? body.repo.trim().match(/^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([\w./-]+))?\/?$/) : null;
      if (!m) return json({ error: 'リポジトリは owner/name か GitHub の URL で指定してください' }, 400);
      const upstream = await fetch(`https://codeload.github.com/${m[1]}/${m[2]}/zip/${m[3] ? encodeURIComponent(m[3]).replace(/%2F/g, '/') : 'HEAD'}`, {
        headers: { 'user-agent': 'web-latex' },
      }).catch(() => null);
      if (!upstream?.ok) return json({ error: upstream?.status === 404 ? 'リポジトリが見つかりません（公開リポジトリのみ対応しています）' : 'GitHub から取得できませんでした' }, 502);
      if (Number(upstream.headers.get('content-length') ?? 0) > 50 * 1024 * 1024) return json({ error: 'リポジトリが大きすぎます（50 MB まで）' }, 413);
      // GitHub usually sends no length for these archives, so the limit is also enforced while streaming.
      let received = 0;
      const capped = upstream.body!.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            received += chunk.byteLength;
            if (received > 50 * 1024 * 1024) controller.error(new Error('too large'));
            else controller.enqueue(chunk);
          },
        }),
      );
      return new Response(capped, { headers: { 'content-type': 'application/zip', 'x-wl-name': encodeURIComponent(m[2]) } });
    }

    const directory = env.USERS.get(env.USERS.idFromName(user.id));
    if (path === '/api/me/projects' && request.method === 'GET') {
      return json({ projects: await directory.list() });
    }
    const mine = path.match(/^\/api\/me\/projects\/([^/]+)$/);
    if (mine && request.method === 'PATCH') {
      const body = (await request.json().catch(() => null)) as { archived?: unknown; tags?: unknown } | null;
      if (typeof body?.archived === 'boolean') await directory.setArchived(mine[1], body.archived);
      if (Array.isArray(body?.tags)) {
        const tags = [...new Set(body.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim().slice(0, 30)).filter(Boolean))].slice(0, 10);
        await directory.setTags(mine[1], tags);
      }
      return json({ ok: true });
    }
    if (mine && request.method === 'DELETE') {
      await directory.remove(mine[1]);
      return json({ ok: true });
    }

    if (path === '/api/projects' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { name?: string; template?: string };
      // "empty" is for projects that are filled from an uploaded ZIP right after creation.
      const template =
        body.template === 'empty' || (TEMPLATE_IDS as readonly string[]).includes(body.template ?? '')
          ? (body.template as TemplateId | 'empty')
          : 'ja-lualatex';
      const name = (typeof body.name === 'string' ? body.name.trim() : '').slice(0, 200) || '無題のプロジェクト';
      const id = newProjectId();
      await env.ROOM.get(env.ROOM.idFromName(id)).init(id, name, template, user);
      await directory.touch(id, name);
      return json({ id, name }, 201);
    }

    const m = path.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
    if (m) {
      if (!ID_RE.test(m[1])) return json({ error: 'not found' }, 404);
      const forwarded = new Request(request);
      forwarded.headers.set(USER_HEADER, encodeURIComponent(user.name));
      forwarded.headers.set('x-wl-uid', encodeURIComponent(user.id));
      forwarded.headers.set('x-wl-email', encodeURIComponent(user.email));
      const response = await env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(forwarded);
      // Opening a project (the client asks for /info first) files it under "my projects".
      if (m[2] === '/info' && request.method === 'GET' && response.ok) {
        const info = (await response.clone().json()) as { name?: string };
        ctx.waitUntil(directory.touch(m[1], info.name ?? ''));
      }
      if (!m[2] && request.method === 'DELETE' && response.ok) {
        const gone = !((await response.clone().json()) as { trashed?: boolean }).trashed;
        ctx.waitUntil(gone ? directory.remove(m[1]) : directory.setTrashed(m[1], true));
      }
      if (m[2] === '/restore' && response.ok) ctx.waitUntil(directory.setTrashed(m[1], false));
      // Someone else's view of a project that went to the trash: drop it from their list.
      if (m[2] === '/info' && response.status === 410 && ((await response.clone().json()) as { role?: string }).role !== 'owner') ctx.waitUntil(directory.remove(m[1]));
      return response;
    }

    return json({ error: 'not found' }, 404);
  },
} satisfies ExportedHandler<Env>;
