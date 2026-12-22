import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { getContainer } from '@cloudflare/containers';
import { json, type Env } from './env';
import { TEMPLATES } from './templates';
import {
  ENGINES,
  Y_ASSETS,
  Y_BUILD,
  Y_FILES,
  Y_SETTINGS,
  normalizePath,
  type AssetRef,
  type BuildState,
  type Engine,
  type Role,
  type Sharing,
  type TemplateId,
} from '../shared/protocol';

// y-websocket wire protocol message types.
const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_QUERY_AWARENESS = 3;

/** Durable Object SQLite rows are capped at 2 MB; a multiple of 3 keeps base64 chunks concatenable. */
const CHUNK = 3 * 256 * 1024;
const MAX_BLOB_BYTES = 95 * 1024 * 1024;
const COMPACT_AFTER_UPDATES = 300;
const PDF_BLOB = '__pdf';
const MAX_HISTORY = 200;
const MAX_HISTORY_FILE_CHARS = 500_000;
const BLOB_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

interface SocketState {
  /** awareness clientID -> last seen clock, so a dropped socket's cursors can be removed. */
  clients: Record<string, number>;
  /** Who is on the other end, so permissions can be re-evaluated when sharing changes. */
  who: Caller;
  role: Role;
}

/** The verified user, as the worker passes it along. */
interface Caller {
  id: string;
  email: string;
  name: string;
}

interface Owner {
  id: string;
  email: string;
  name: string;
}

const TRASH_DAYS = 30;
const DEFAULT_SHARING: Sharing = { link: 'edit', members: {} };
const RANK: Record<Role, number> = { view: 1, edit: 2, owner: 3 };

interface CompileResult {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  log: string;
  output: string;
  pdfBase64: string | null;
}

/**
 * One instance per project. Holds the authoritative Y.Doc, relays edits between browsers over
 * hibernatable WebSockets, stores binary files, and drives compiles in the project's container.
 */
export class ProjectRoom extends DurableObject<Env> {
  private sql: SqlStorage;
  private doc!: Y.Doc;
  private updateGroups = 0;
  private compiling = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.open();
    // A fresh instance has no compile in flight, so a "compiling" flag left in the document belongs
    // to a run that was cut short (eviction, deploy). Clear it or every client would wait on it.
    if (this.doc.getMap(Y_BUILD).get('status') === 'compiling') {
      this.setBuild({ status: 'error', message: 'コンパイルが中断されました。もう一度お試しください。', finishedAt: Date.now() });
    }
  }

  /** Create the tables if needed and load the document. Also used to start over after a delete. */
  private open(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS updates (grp INTEGER NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (grp, idx));
      CREATE TABLE IF NOT EXISTS blobs (id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, idx));
      CREATE TABLE IF NOT EXISTS blob_meta (id TEXT PRIMARY KEY, size INTEGER NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, by TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history_files (hid INTEGER NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (hid, path));
    `);
    // Added after the first release: named versions.
    try {
      this.sql.exec("ALTER TABLE history ADD COLUMN label TEXT NOT NULL DEFAULT ''");
    } catch {
      /* already there */
    }
    this.doc = new Y.Doc();
    this.updateGroups = 0;
    this.loadDoc();
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.persistUpdate(update);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.broadcast(encoding.toUint8Array(enc), origin instanceof WebSocket ? origin : undefined);
    });
  }

  // ------------------------------------------------------------ permissions

  private get owner(): Owner | null {
    const raw = this.kvGet('owner');
    return raw ? (JSON.parse(raw) as Owner) : null;
  }

  private get sharing(): Sharing {
    const raw = this.kvGet('sharing');
    return raw ? (JSON.parse(raw) as Sharing) : DEFAULT_SHARING;
  }

  /** What this person may do here; null means the project is closed to them. */
  private roleOf(who: Caller): Role | null {
    const owner = this.owner;
    // Projects from before ownership existed stay open to everyone who has the link.
    if (!owner) return 'edit';
    // After a transfer the new owner is known by e-mail until their first visit.
    if (owner.id ? who.id === owner.id : !!who.email && who.email.toLowerCase() === owner.email) {
      if (!owner.id && who.id) this.kvSet('owner', JSON.stringify({ id: who.id, email: owner.email, name: who.name } satisfies Owner));
      return 'owner';
    }
    const sharing = this.sharing;
    const member = who.email ? sharing.members[who.email.toLowerCase()] : undefined;
    const link = sharing.link === 'none' ? null : sharing.link;
    if (member && link) return RANK[member] >= RANK[link] ? member : link;
    return member ?? link;
  }

  private caller(request: Request): Caller {
    const header = (name: string) => decodeURIComponent(request.headers.get(name) ?? '');
    return { id: header('x-wl-uid'), email: header('x-wl-email'), name: header('x-wl-user') };
  }

  /** Sharing settings; the list of invited people is only shown to the owner. */
  private shareInfo(full: boolean): Response {
    const sharing = this.sharing;
    return json({ owner: this.owner?.name ?? null, sharing: full ? sharing : { link: sharing.link, members: {} } });
  }

  private async updateSharing(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as Partial<Sharing> | null;
    const link = body?.link;
    if (link !== 'edit' && link !== 'view' && link !== 'none') return json({ error: '設定が正しくありません' }, 400);
    const members: Sharing['members'] = {};
    for (const [email, role] of Object.entries(body?.members ?? {}).slice(0, 200)) {
      const key = email.trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+$/.test(key) && (role === 'edit' || role === 'view')) members[key] = role;
    }
    this.kvSet('sharing', JSON.stringify({ link, members } satisfies Sharing));

    // Apply the new rules to the people already connected, then tell every client to re-check.
    for (const ws of this.ctx.getWebSockets()) {
      const state = ws.deserializeAttachment() as SocketState | null;
      if (!state) continue;
      const role = this.roleOf(state.who);
      if (!role) {
        this.dropSocket(ws);
        ws.close(4003, 'access revoked');
      } else if (role !== state.role) {
        ws.serializeAttachment({ ...state, role });
      }
    }
    this.doc.transact(() => this.doc.getMap(Y_SETTINGS).set('sharingVersion', Date.now()), 'server');
    return this.shareInfo(true);
  }

  /** Resolve once the document has caught up with the given state vector (base64), or after a few seconds. */
  private async waitForState(seen: string): Promise<void> {
    let wanted: Map<number, number>;
    try {
      wanted = Y.decodeStateVector(Uint8Array.from(atob(seen), (c) => c.charCodeAt(0)));
    } catch {
      return;
    }
    const behind = () => {
      const have = Y.decodeStateVector(Y.encodeStateVector(this.doc));
      for (const [client, clock] of wanted) if ((have.get(client) ?? 0) < clock) return true;
      return false;
    };
    for (let waited = 0; behind() && waited < 15_000; waited += 50) await new Promise((r) => setTimeout(r, 50));
  }

  /** Hand the project to someone else; the previous owner stays on as an editor. */
  private async transferOwnership(request: Request, from: Caller): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return json({ error: 'メールアドレスの形式が正しくありません' }, 400);
    if (email === from.email.toLowerCase()) return json({ error: 'すでにあなたがオーナーです' }, 400);
    const sharing = this.sharing;
    const members = { ...sharing.members };
    delete members[email];
    if (from.email) members[from.email.toLowerCase()] = 'edit';
    this.kvSet('owner', JSON.stringify({ id: '', email, name: email } satisfies Owner));
    this.kvSet('sharing', JSON.stringify({ link: sharing.link, members } satisfies Sharing));
    for (const ws of this.ctx.getWebSockets()) {
      const state = ws.deserializeAttachment() as SocketState | null;
      const role = state ? this.roleOf(state.who) : null;
      if (state && role) ws.serializeAttachment({ ...state, role });
    }
    this.doc.transact(() => this.doc.getMap(Y_SETTINGS).set('sharingVersion', Date.now()), 'server');
    return json({ ok: true });
  }

  /** Put the project in the trash: nobody can open it, and it is removed for good after 30 days. */
  private async trashProject(): Promise<Response> {
    this.kvSet('trashed', String(Date.now()));
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'project deleted');
    await this.ctx.storage.setAlarm(Date.now() + TRASH_DAYS * 24 * 60 * 60 * 1000);
    return json({ ok: true, trashed: true });
  }

  override async alarm(): Promise<void> {
    if (this.projectId && this.kvGet('trashed')) await this.deleteProject();
  }

  /** Remove the project for good: document, files, history, PDF, and its sandbox. */
  private async deleteProject(): Promise<Response> {
    const id = this.projectId!;
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'project deleted');
    if (!this.env.COMPILER_URL) {
      try {
        await getContainer(this.env.COMPILER, id).destroy();
      } catch {
        /* no sandbox running */
      }
    }
    await this.ctx.storage.deleteAll();
    this.open();
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- storage

  private kvGet(key: string): string | null {
    const row = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray()[0];
    return row ? row.value : null;
  }

  private kvSet(key: string, value: string): void {
    this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  private get projectId(): string | null {
    return this.kvGet('id');
  }

  private loadDoc(): void {
    const rows = this.sql.exec<{ grp: number; data: ArrayBuffer }>('SELECT grp, data FROM updates ORDER BY grp, idx');
    let current = -1;
    let parts: Uint8Array[] = [];
    const flush = () => {
      if (parts.length === 0) return;
      try {
        Y.applyUpdate(this.doc, concat(parts));
      } catch (err) {
        console.error('skipping unreadable update group', current, err);
      }
      this.updateGroups++;
      parts = [];
    };
    for (const row of rows) {
      if (row.grp !== current) {
        flush();
        current = row.grp;
      }
      parts.push(new Uint8Array(row.data));
    }
    flush();
  }

  private writeUpdateGroup(update: Uint8Array): number {
    const grp = (this.sql.exec<{ g: number | null }>('SELECT MAX(grp) AS g FROM updates').one().g ?? 0) + 1;
    for (let i = 0, idx = 0; i < update.length || idx === 0; i += CHUNK, idx++) {
      this.sql.exec('INSERT INTO updates (grp, idx, data) VALUES (?, ?, ?)', grp, idx, update.subarray(i, i + CHUNK));
    }
    return grp;
  }

  private persistUpdate(update: Uint8Array): void {
    this.writeUpdateGroup(update);
    if (++this.updateGroups >= COMPACT_AFTER_UPDATES) this.compact();
  }

  /** Replace the update log with a single snapshot. Synchronous, so it is atomic within the DO. */
  private compact(): void {
    if (this.updateGroups <= 1) return;
    const grp = this.writeUpdateGroup(Y.encodeStateAsUpdate(this.doc));
    this.sql.exec('DELETE FROM updates WHERE grp < ?', grp);
    this.updateGroups = 1;
  }

  private blobSize(id: string): number | null {
    const row = this.sql.exec<{ size: number }>('SELECT size FROM blob_meta WHERE id = ?', id).toArray()[0];
    return row ? row.size : null;
  }

  private deleteBlob(id: string): void {
    this.sql.exec('DELETE FROM blobs WHERE id = ?', id);
    this.sql.exec('DELETE FROM blob_meta WHERE id = ?', id);
  }

  private putBlob(id: string, data: Uint8Array): void {
    this.deleteBlob(id);
    for (let i = 0, idx = 0; i < data.length; i += CHUNK, idx++) {
      this.sql.exec('INSERT INTO blobs (id, idx, data) VALUES (?, ?, ?)', id, idx, data.subarray(i, i + CHUNK));
    }
    this.sql.exec('INSERT INTO blob_meta (id, size, created) VALUES (?, ?, ?)', id, data.length, Date.now());
  }

  private blobChunk(id: string, idx: number): Uint8Array | null {
    const row = this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM blobs WHERE id = ? AND idx = ?', id, idx).toArray()[0];
    return row ? new Uint8Array(row.data) : null;
  }

  private blobResponse(id: string, contentType: string, extra: Record<string, string> = {}): Response {
    const size = this.blobSize(id);
    if (size === null) return json({ error: 'not found' }, 404);
    let idx = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const chunk = this.blobChunk(id, idx++);
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        'content-type': contentType,
        'content-length': String(size),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...extra,
      },
    });
  }

  /** Drop uploaded files nothing refers to any more (deleted, or replaced by a new upload). */
  private collectGarbage(): void {
    const live = new Set<string>([PDF_BLOB]);
    for (const ref of this.doc.getMap<AssetRef>(Y_ASSETS).values()) if (ref?.id) live.add(ref.id);
    // Leave recent uploads alone: the client stores the bytes first and references them afterwards,
    // and an undo may bring a just-deleted file back.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const stale = this.sql.exec<{ id: string }>('SELECT id FROM blob_meta WHERE created < ?', cutoff).toArray();
    for (const { id } of stale) if (!live.has(id)) this.deleteBlob(id);
  }

  // --------------------------------------------------------------- history

  /**
   * Keep a readable copy of every text file, so work can be recovered after a bad edit or a
   * deletion. Taken at natural checkpoints (each compile, the last person leaving) and only
   * when something changed since the previous one.
   */
  private async snapshot(by: string): Promise<number | null> {
    const entries: [string, string][] = [];
    for (const [path, text] of this.doc.getMap<Y.Text>(Y_FILES)) {
      if (!(text instanceof Y.Text)) continue;
      const content = text.toString();
      if (content.length <= MAX_HISTORY_FILE_CHARS) entries.push([path, content]);
    }
    entries.sort(([a], [b]) => (a < b ? -1 : 1));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(entries)));
    const digest = toBase64(new Uint8Array(hash));
    const last = this.sql.exec<{ digest: string }>('SELECT digest FROM history ORDER BY id DESC LIMIT 1').toArray()[0];
    if (last?.digest === digest) return null;
    const hid = this.sql
      .exec<{ id: number }>('INSERT INTO history (at, by, digest) VALUES (?, ?, ?) RETURNING id', Date.now(), by, digest)
      .one().id;
    for (const [path, content] of entries) {
      this.sql.exec('INSERT INTO history_files (hid, path, content) VALUES (?, ?, ?)', hid, path, content);
    }
    // Old automatic versions are dropped; the ones somebody named are kept.
    const cutoff = this.sql.exec<{ id: number }>('SELECT id FROM history ORDER BY id DESC LIMIT 1 OFFSET ?', MAX_HISTORY).toArray()[0];
    if (cutoff) {
      this.sql.exec("DELETE FROM history_files WHERE hid IN (SELECT id FROM history WHERE id <= ? AND label = '')", cutoff.id);
      this.sql.exec("DELETE FROM history WHERE id <= ? AND label = ''", cutoff.id);
    }
    return hid;
  }

  /** Name a version; with no id, save the current state first (or name the latest when nothing changed). */
  private async labelVersion(request: Request, id: number | null, by: string): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { label?: unknown } | null;
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 100) : '';
    if (id === null) {
      if (!label) return json({ error: '名前を入力してください' }, 400);
      id = (await this.snapshot(by)) ?? this.sql.exec<{ id: number }>('SELECT id FROM history ORDER BY id DESC LIMIT 1').toArray()[0]?.id ?? null;
      if (id === null) return json({ error: '保存する内容がありません' }, 400);
    }
    this.sql.exec('UPDATE history SET label = ? WHERE id = ?', label, id);
    return this.historyList();
  }

  private historyList(): Response {
    const rows = this.sql.exec<{ id: number; at: number; by: string; label: string }>('SELECT id, at, by, label FROM history ORDER BY id DESC').toArray();
    return json({ snapshots: rows });
  }

  private historyGet(id: number): Response {
    const files: Record<string, string> = {};
    for (const row of this.sql.exec<{ path: string; content: string }>('SELECT path, content FROM history_files WHERE hid = ?', id)) {
      files[row.path] = row.content;
    }
    return json({ files });
  }

  // ------------------------------------------------------------------- RPC

  /** Called once by the worker when a project is created. */
  async init(id: string, name: string, template: TemplateId | 'empty', owner: Owner): Promise<void> {
    if (this.projectId) return;
    const tpl = template === 'empty' ? { engine: 'pdflatex' as Engine, files: {} } : (TEMPLATES[template] ?? TEMPLATES.blank);
    this.doc.transact(() => {
      const files = this.doc.getMap<Y.Text>(Y_FILES);
      for (const [path, content] of Object.entries(tpl.files)) files.set(path, new Y.Text(content));
      const settings = this.doc.getMap(Y_SETTINGS);
      settings.set('name', name);
      settings.set('mainFile', 'main.tex');
      settings.set('engine', tpl.engine);
      const build = this.doc.getMap(Y_BUILD);
      build.set('status', 'idle');
      build.set('version', 0);
    });
    this.kvSet('created', String(Date.now()));
    this.kvSet('owner', JSON.stringify(owner));
    this.kvSet('sharing', JSON.stringify(DEFAULT_SHARING));
    this.kvSet('id', id);
  }

  // ------------------------------------------------------------------ HTTP

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const rest = url.pathname.replace(/^\/api\/projects\/[^/]+/, '') || '/';
    if (!this.projectId) return json({ error: 'プロジェクトが見つかりません' }, 404);

    const who = this.caller(request);
    const role = this.roleOf(who);
    if (!role) return json({ error: 'このプロジェクトへのアクセス権がありません' }, 403);
    const canEdit = RANK[role] >= RANK.edit;
    const readOnly = () => json({ error: '閲覧のみの権限です' }, 403);

    // In the trash: closed to everyone; the owner can bring it back or remove it for good.
    if (this.kvGet('trashed')) {
      if (role === 'owner' && rest === '/restore' && request.method === 'POST') {
        this.sql.exec("DELETE FROM kv WHERE key = 'trashed'");
        await this.ctx.storage.deleteAlarm();
        return json({ ok: true });
      }
      if (role === 'owner' && rest === '/' && request.method === 'DELETE') return this.deleteProject();
      return json({ error: 'このプロジェクトはゴミ箱にあります', trashed: true, role, name: this.doc.getMap(Y_SETTINGS).get('name') ?? '' }, 410);
    }

    if (rest === '/ws') return this.handleSocket(request, who, role);
    if (rest === '/info' && request.method === 'GET') {
      return json({
        id: this.projectId,
        name: this.doc.getMap(Y_SETTINGS).get('name') ?? '',
        role,
        owner: this.owner?.name ?? null,
      });
    }
    if (rest === '/share' && request.method === 'GET') return this.shareInfo(role === 'owner');
    if (rest === '/share' && request.method === 'PUT') {
      return role === 'owner' ? this.updateSharing(request) : json({ error: 'オーナーだけが変更できます' }, 403);
    }
    if (rest === '/owner' && request.method === 'PUT') {
      return role === 'owner' ? this.transferOwnership(request, who) : json({ error: 'オーナーだけが変更できます' }, 403);
    }
    if (rest === '/' && request.method === 'DELETE') {
      if (role !== 'owner') return json({ error: 'オーナーだけが削除できます' }, 403);
      return url.searchParams.has('permanent') ? this.deleteProject() : this.trashProject();
    }
    if (rest === '/compile' && request.method === 'POST') return canEdit ? this.handleCompile(request) : readOnly();
    if (rest === '/warm' && request.method === 'POST') {
      // An editor opened the project: boot the sandbox now so the first compile does not wait for it.
      if (canEdit && !this.env.COMPILER_URL) this.ctx.waitUntil(getContainer(this.env.COMPILER, this.projectId!).warm());
      return json({ ok: true });
    }
    if (rest === '/history' && request.method === 'GET') return this.historyList();
    const snap = rest.match(/^\/history\/(\d+)$/);
    if (snap && request.method === 'GET') return this.historyGet(Number(snap[1]));
    if (snap && request.method === 'PUT') return canEdit ? this.labelVersion(request, Number(snap[1]), who.name) : readOnly();
    if (rest === '/history' && request.method === 'POST') return canEdit ? this.labelVersion(request, null, who.name) : readOnly();
    if (rest === '/synctex' && request.method === 'POST') return this.handleSynctex(request);
    if (rest === '/pdf' && request.method === 'GET') {
      return this.blobResponse(PDF_BLOB, 'application/pdf', { 'content-disposition': 'inline; filename="output.pdf"' });
    }
    if (rest === '/log' && request.method === 'GET') {
      return json({ log: this.kvGet('log') ?? '', output: this.kvGet('output') ?? '' });
    }
    const blob = rest.match(/^\/blob\/([^/]+)$/);
    if (blob && BLOB_ID_RE.test(blob[1]) && blob[1] !== PDF_BLOB) {
      if (request.method === 'PUT') return canEdit ? this.handleUpload(blob[1], request) : readOnly();
      if (request.method === 'GET') {
        // User uploads are served from the app's origin: never let one run as a document.
        return this.blobResponse(blob[1], contentTypeFor(url.searchParams.get('name') ?? ''), {
          'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        });
      }
    }
    return json({ error: 'not found' }, 404);
  }

  private async handleUpload(id: string, request: Request): Promise<Response> {
    if (!request.body) return json({ error: 'empty body' }, 400);
    if (this.blobSize(id) !== null) return json({ error: 'already exists' }, 409);
    // Buffer in the DO's memory first, then write in one synchronous (atomic) step.
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = request.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BLOB_BYTES) return json({ error: 'ファイルが大きすぎます (上限 95 MB)' }, 413);
      parts.push(value);
    }
    this.putBlob(id, concat(parts));
    return json({ id, size }, 201);
  }

  // ------------------------------------------------------------- WebSocket

  private handleSocket(request: Request, who: Caller, role: Role): Response {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return json({ error: 'expected websocket' }, 426);
    }
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ clients: {}, who, role } satisfies SocketState);

    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    server.send(encoding.toUint8Array(enc));

    // Awareness (cursors, names) is not kept in this object, which may hibernate at any time.
    // Ask the peers already in the room to announce themselves to the newcomer instead.
    const query = encoding.createEncoder();
    encoding.writeVarUint(query, MSG_QUERY_AWARENESS);
    this.broadcast(encoding.toUint8Array(query), server);

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private broadcast(message: Uint8Array, except?: WebSocket): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(message);
      } catch {
        /* socket is closing; its close handler cleans up */
      }
    }
  }

  override async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (typeof message === 'string') return;
    try {
      const data = new Uint8Array(message);
      const decoder = decoding.createDecoder(data);
      const type = decoding.readVarUint(decoder);
      if (type === MSG_SYNC) {
        // Step 1 only asks for our state; anything else carries edits, which viewers may not make.
        const state = ws.deserializeAttachment() as SocketState | null;
        if (state?.role === 'view' && decoding.peekVarUint(decoder) !== syncProtocol.messageYjsSyncStep1) return;
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.readSyncMessage(decoder, enc, this.doc, ws);
        if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
      } else if (type === MSG_AWARENESS) {
        this.trackAwareness(ws, decoding.readVarUint8Array(decoder));
        // Echoed to the sender too: y-websocket treats 30 s of silence as a dead connection.
        this.broadcast(data);
      } else if (type === MSG_QUERY_AWARENESS) {
        this.broadcast(data, ws);
      }
    } catch (err) {
      console.error('bad websocket message', err);
    }
  }

  private trackAwareness(ws: WebSocket, update: Uint8Array): void {
    const state = ws.deserializeAttachment() as SocketState | null;
    if (!state) return;
    const decoder = decoding.createDecoder(update);
    const count = decoding.readVarUint(decoder);
    let changed = false;
    for (let i = 0; i < count; i++) {
      const clientId = String(decoding.readVarUint(decoder));
      const clock = decoding.readVarUint(decoder);
      const value = decoding.readVarString(decoder);
      if (value === 'null') {
        if (clientId in state.clients) {
          delete state.clients[clientId];
          changed = true;
        }
      } else if (Object.keys(state.clients).length < 8 || clientId in state.clients) {
        if (state.clients[clientId] !== clock) changed = true;
        state.clients[clientId] = clock;
      }
    }
    if (changed) ws.serializeAttachment(state);
  }

  private dropSocket(ws: WebSocket): void {
    const state = ws.deserializeAttachment() as SocketState | null;
    const ids = Object.keys(state?.clients ?? {});
    if (ids.length > 0) {
      const update = encoding.createEncoder();
      encoding.writeVarUint(update, ids.length);
      for (const id of ids) {
        encoding.writeVarUint(update, Number(id));
        encoding.writeVarUint(update, state!.clients[id] + 1);
        encoding.writeVarString(update, 'null');
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, encoding.toUint8Array(update));
      this.broadcast(encoding.toUint8Array(enc), ws);
    }
    if (this.ctx.getWebSockets().filter((s) => s !== ws).length === 0) {
      this.compact();
      this.ctx.waitUntil(this.snapshot(''));
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.dropSocket(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      /* already closed */
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.dropSocket(ws);
  }

  // --------------------------------------------------------------- compile

  private setBuild(patch: Partial<BuildState>): void {
    const build = this.doc.getMap(Y_BUILD);
    this.doc.transact(() => {
      for (const [k, v] of Object.entries(patch)) build.set(k, v);
    }, 'server');
  }

  private async handleCompile(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as { clean?: boolean; seen?: string };
    const by = decodeURIComponent(request.headers.get('x-wl-user') ?? '');
    // The request can overtake the caller's latest edits, which travel over the WebSocket.
    // Wait until this document contains everything the caller had when they asked.
    if (typeof body.seen === 'string') await this.waitForState(body.seen);
    if (this.compiling) return json({ error: 'すでにコンパイル中です' }, 409);
    this.compiling = true;

    const build = this.doc.getMap(Y_BUILD);
    const version = (build.get('version') as number | undefined) ?? 0;
    const startedAt = Date.now();
    this.setBuild({ status: 'compiling', startedAt, by, message: '' });

    try {
      this.collectGarbage();
      await this.snapshot(by);
      const result = await this.runCompiler(Boolean(body.clean));
      if (result.pdfBase64) {
        this.putBlob(PDF_BLOB, fromBase64(result.pdfBase64));
      }
      this.kvSet('log', result.log ?? '');
      this.kvSet('output', result.output ?? '');
      this.setBuild({
        status: result.ok ? 'success' : 'error',
        version: version + 1,
        ...(result.pdfBase64 ? { pdfVersion: version + 1 } : {}),
        finishedAt: Date.now(),
        durationMs: Date.now() - startedAt,
        hasPdf: this.blobSize(PDF_BLOB) !== null,
        message: result.timedOut ? 'タイムアウトしました' : result.ok ? '' : result.pdfBase64 ? 'エラーがあります (PDF は生成されました)' : 'コンパイルに失敗しました',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.kvSet('log', '');
      this.kvSet('output', `コンパイル環境に接続できませんでした。\n\n${message}`);
      this.setBuild({
        status: 'error',
        version: version + 1,
        finishedAt: Date.now(),
        durationMs: Date.now() - startedAt,
        hasPdf: this.blobSize(PDF_BLOB) !== null,
        message: 'コンパイル環境の起動に失敗しました',
      });
    } finally {
      this.compiling = false;
    }
    return json(build.toJSON());
  }

  /** PDF <-> source lookups. Only answered while the sandbox still holds the last build. */
  private async handleSynctex(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const main = normalizePath(String(this.doc.getMap(Y_SETTINGS).get('mainFile') ?? 'main.tex')) ?? 'main.tex';
    const init: RequestInit = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, main }),
    };
    try {
      let response: Response;
      if (this.env.COMPILER_URL) {
        response = await fetch(new URL('/synctex', this.env.COMPILER_URL), init);
      } else {
        const compiler = getContainer(this.env.COMPILER, this.projectId!);
        // Never wake a sleeping sandbox for this: it would boot with an empty build directory.
        if (!(await compiler.isAwake())) return json({ result: null, asleep: true });
        response = await compiler.fetch(new Request('http://compiler/synctex', init));
      }
      if (!response.ok) return json({ result: null });
      return json(await response.json());
    } catch {
      return json({ result: null });
    }
  }

  /** The request body is generated lazily so big projects are never held in memory at once. */
  private *compileRequestParts(clean: boolean): Generator<string> {
    const settings = this.doc.getMap(Y_SETTINGS);
    const engine = settings.get('engine') as Engine;
    const header = {
      main: normalizePath(String(settings.get('mainFile') ?? 'main.tex')) ?? 'main.tex',
      engine: ENGINES.includes(engine) ? engine : 'pdflatex',
      timeoutSec: Math.max(10, Number(this.env.COMPILE_TIMEOUT_SEC) || 300),
      shellEscape: true,
      haltOnError: settings.get('haltOnError') === true,
      clean,
    };
    yield JSON.stringify(header).slice(0, -1) + ',"files":[';
    let first = true;
    const seen = new Set<string>();
    for (const [rawPath, text] of this.doc.getMap<Y.Text>(Y_FILES)) {
      const path = normalizePath(rawPath);
      if (!path || seen.has(path) || !(text instanceof Y.Text)) continue;
      seen.add(path);
      yield (first ? '' : ',') + JSON.stringify({ path, text: text.toString() });
      first = false;
    }
    for (const [rawPath, ref] of this.doc.getMap<AssetRef>(Y_ASSETS)) {
      const path = normalizePath(rawPath);
      if (!path || seen.has(path) || !ref?.id || this.blobSize(ref.id) === null) continue;
      seen.add(path);
      yield (first ? '' : ',') + `{"path":${JSON.stringify(path)},"base64":"`;
      for (let idx = 0; ; idx++) {
        const chunk = this.blobChunk(ref.id, idx);
        if (!chunk) break;
        yield toBase64(chunk);
      }
      yield '"}';
      first = false;
    }
    yield ']}';
  }

  private compileRequestBody(clean: boolean): ReadableStream<Uint8Array> {
    const parts = this.compileRequestParts(clean);
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const { value, done } = parts.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      },
    });
  }

  private async runCompiler(clean: boolean): Promise<CompileResult> {
    const init = (): RequestInit => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: this.compileRequestBody(clean),
    });
    let lastError: unknown;
    // A cold container can take a while to come up; try a few times before giving up.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 3000));
      try {
        const response = this.env.COMPILER_URL
          ? await fetch(new URL('/compile', this.env.COMPILER_URL), init())
          : await getContainer(this.env.COMPILER, this.projectId!).fetch(new Request('http://compiler/compile', init()));
        const text = await response.text();
        if (response.ok) return JSON.parse(text) as CompileResult;
        lastError = new Error(`compiler responded ${response.status}: ${text.slice(0, 2000)}`);
        if (response.status < 500) break;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function contentTypeFor(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const types: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
  };
  return types[ext] ?? 'application/octet-stream';
}
