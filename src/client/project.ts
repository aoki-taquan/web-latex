import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  ENGINES,
  ENGINE_LABELS,
  Y_ASSETS,
  Y_BUILD,
  Y_FILES,
  Y_SETTINGS,
  isTextPath,
  normalizePath,
  type AssetRef,
  type BuildState,
  type Engine,
} from '../shared/protocol';
import { clear, confirmDialog, downloadBlob, h, promptDialog, showMenu, toast, type MenuItem } from './dom';
import { Editor } from './editor';
import { PdfView } from './pdfview';
import { parseLog, type Problem } from './logparse';
import { getUser, rememberProject, setUserName, store } from './storage';

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const STALE_COMPILE_MS = 15 * 60 * 1000;

interface TreeNode {
  name: string;
  path: string;
  children?: Map<string, TreeNode>;
}

export async function openProject(root: HTMLElement, id: string): Promise<void> {
  const api = `/api/projects/${id}`;
  const info = await fetch(`${api}/info`);
  if (!info.ok) {
    root.replaceChildren(
      h(
        'div',
        { class: 'center-message' },
        h('h1', null, info.status === 404 ? 'プロジェクトが見つかりません' : '読み込みに失敗しました'),
        h('p', { class: 'muted' }, 'URL が正しいか確認してください。'),
        h('a', { class: 'btn primary', href: '/' }, 'ホームへ戻る'),
      ),
    );
    return;
  }

  // ------------------------------------------------------------- document
  const doc = new Y.Doc();
  const files = doc.getMap<Y.Text>(Y_FILES);
  const assets = doc.getMap<AssetRef>(Y_ASSETS);
  const settings = doc.getMap<string>(Y_SETTINGS);
  const build = doc.getMap<unknown>(Y_BUILD);
  const wsBase = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/projects/${id}`;
  const provider = new WebsocketProvider(wsBase, 'ws', doc);
  const awareness = provider.awareness;
  const user = getUser();
  awareness.setLocalStateField('user', { name: user.name, color: user.color, colorLight: user.color + '33' });

  // ------------------------------------------------------------- skeleton
  const nameInput = h('input', { class: 'project-name', 'aria-label': 'プロジェクト名', spellcheck: false, maxLength: 200 });
  const usersEl = h('div', { class: 'users' });
  const connEl = h('span', { class: 'conn', hidden: true }, '再接続中…');
  const engineSelect = h(
    'select',
    { class: 'select', 'aria-label': 'エンジン', title: 'LaTeX エンジン' },
    ...ENGINES.map((e) => h('option', { value: e }, ENGINE_LABELS[e])),
  );
  const compileBtn = h('button', { class: 'btn primary compile', title: 'コンパイル (Ctrl/⌘ + S)' }, 'コンパイル');
  const compileMenuBtn = h('button', { class: 'btn primary compile-more', 'aria-label': 'コンパイルのオプション' }, '▾');
  const projectMenuBtn = h('button', { class: 'btn icon', 'aria-label': 'プロジェクトメニュー', title: 'メニュー' }, '⋯');
  const shareBtn = h('button', { class: 'btn' }, '共有');

  const treeEl = h('div', { class: 'tree', role: 'tree' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  const zipInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  const sidebar = h(
    'aside',
    { class: 'sidebar' },
    h(
      'div',
      { class: 'pane-head' },
      h('span', { class: 'pane-title' }, 'ファイル'),
      h('button', { class: 'btn icon small', title: '新規ファイル', 'aria-label': '新規ファイル', onclick: () => void createFile() }, '＋'),
      h('button', { class: 'btn icon small', title: 'アップロード', 'aria-label': 'アップロード', onclick: () => fileInput.click() }, '⤒'),
    ),
    treeEl,
    fileInput,
    zipInput,
  );

  const pathEl = h('span', { class: 'pane-title path' }, '');
  const editorHost = h('div', { class: 'editor-host' });
  const previewHost = h('div', { class: 'preview-host', hidden: true });
  const editorPane = h('section', { class: 'editor-pane' }, h('div', { class: 'pane-head' }, pathEl), editorHost, previewHost);

  const pdfTab = h('button', { class: 'tab active' }, 'PDF');
  const logTab = h('button', { class: 'tab' }, 'ログ');
  const statusEl = h('span', { class: 'build-status' });
  const zoomLabel = h('button', { class: 'btn small zoom-label', title: '幅に合わせる' }, '幅に合わせる');
  const zoomOut = h('button', { class: 'btn icon small', 'aria-label': '縮小', title: '縮小' }, '−');
  const zoomIn = h('button', { class: 'btn icon small', 'aria-label': '拡大', title: '拡大' }, '＋');
  const pdfDownload = h('a', { class: 'btn icon small', title: 'PDF をダウンロード', 'aria-label': 'PDF をダウンロード', href: `${api}/pdf` }, '⤓');
  const pdfTools = h('div', { class: 'pdf-tools' }, zoomOut, zoomLabel, zoomIn, pdfDownload);
  const pdfHost = h('div', { class: 'pdf-host' });
  const pdfEmpty = h('div', { class: 'empty' }, 'まだ PDF がありません。「コンパイル」を押してください。');
  const logHost = h('div', { class: 'log-host', hidden: true });
  const outputPane = h(
    'section',
    { class: 'output-pane' },
    h('div', { class: 'pane-head' }, h('div', { class: 'tabs' }, pdfTab, logTab), statusEl, pdfTools),
    pdfHost,
    pdfEmpty,
    logHost,
  );

  const splitA = h('div', { class: 'splitter', 'aria-hidden': 'true' });
  const splitB = h('div', { class: 'splitter', 'aria-hidden': 'true' });
  const loading = h('div', { class: 'loading' }, '接続中…');
  const mobileNav = h(
    'nav',
    { class: 'mobile-tabs' },
    ...(['files', 'editor', 'output'] as const).map((view) =>
      h('button', { dataset: { view }, onclick: () => setView(view) }, { files: 'ファイル', editor: 'エディタ', output: 'PDF' }[view]),
    ),
  );
  const app = h(
    'div',
    { class: 'project', dataset: { view: 'editor' } },
    h(
      'header',
      { class: 'topbar' },
      h('a', { class: 'logo', href: '/', title: 'ホーム' }, 'T'),
      nameInput,
      connEl,
      h('div', { class: 'spacer' }),
      usersEl,
      shareBtn,
      projectMenuBtn,
      engineSelect,
      h('div', { class: 'compile-group' }, compileBtn, compileMenuBtn),
    ),
    h('div', { class: 'workspace' }, sidebar, splitA, editorPane, splitB, outputPane, loading),
    mobileNav,
  );
  root.replaceChildren(app);

  function setView(view: 'files' | 'editor' | 'output'): void {
    app.dataset.view = view;
  }

  // ------------------------------------------------------------ splitters
  const sizes = store.get<{ sidebar: number; output: number }>('wl:layout', { sidebar: 220, output: 46 });
  const applySizes = () => {
    app.style.setProperty('--sidebar-w', sizes.sidebar + 'px');
    app.style.setProperty('--output-w', sizes.output + '%');
  };
  applySizes();
  const drag = (handle: HTMLElement, onMove: (x: number, total: number) => void) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      app.classList.add('dragging');
      const rect = app.getBoundingClientRect();
      const move = (ev: PointerEvent) => {
        onMove(ev.clientX - rect.left, rect.width);
        applySizes();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        app.classList.remove('dragging');
        store.set('wl:layout', sizes);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up, { once: true });
      handle.addEventListener('pointercancel', up, { once: true });
    });
  };
  drag(splitA, (x) => (sizes.sidebar = Math.max(140, Math.min(480, x))));
  drag(splitB, (x, total) => (sizes.output = Math.max(15, Math.min(75, ((total - x) / total) * 100))));

  // --------------------------------------------------------------- editor
  const editor = new Editor(editorHost, awareness, { onCompile: () => void compile() });
  const pdf = new PdfView(pdfHost);
  pdf.onZoomChange = (label) => (zoomLabel.textContent = label);
  zoomOut.onclick = () => pdf.setZoom(-1);
  zoomIn.onclick = () => pdf.setZoom(1);
  zoomLabel.onclick = () => pdf.setZoom(0);

  let selected: string | null = null;
  const collapsed = new Set<string>();

  const exists = (path: string) => files.has(path) || assets.has(path);
  const allPaths = () => [...new Set([...files.keys(), ...assets.keys()])].sort((a, b) => a.localeCompare(b));
  const mainFile = () => settings.get('mainFile') ?? 'main.tex';
  const dirOf = (path: string | null) => (path && path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '');

  function select(path: string | null, opts: { focus?: boolean } = {}): void {
    selected = path;
    if (path) store.set(`wl:last:${id}`, path);
    const text = path ? files.get(path) : undefined;
    const asset = path ? assets.get(path) : undefined;
    pathEl.textContent = path ?? '';
    if (text) {
      previewHost.hidden = true;
      editorHost.hidden = false;
      editor.open(text, path!);
      if (opts.focus) editor.focus();
    } else {
      editor.close();
      editorHost.hidden = true;
      previewHost.hidden = false;
      clear(previewHost);
      if (asset && path) {
        const url = `${api}/blob/${asset.id}?name=${encodeURIComponent(path)}`;
        const isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path);
        previewHost.append(
          isImage ? h('img', { src: url, alt: path, class: 'preview-image' }) : h('div', { class: 'preview-icon' }, '📄'),
          h('p', { class: 'muted' }, `${path} · ${formatSize(asset.size)}`),
          h('a', { class: 'btn', href: url, download: path.split('/').pop() }, 'ダウンロード'),
        );
      } else {
        previewHost.append(h('p', { class: 'muted' }, '左のファイル一覧からファイルを選択してください。'));
      }
    }
    renderTree();
  }

  // ----------------------------------------------------------------- tree
  function renderTree(): void {
    const rootNode: TreeNode = { name: '', path: '', children: new Map() };
    for (const path of allPaths()) {
      const parts = path.split('/');
      let node = rootNode;
      parts.forEach((part, i) => {
        const isLeaf = i === parts.length - 1;
        const childPath = parts.slice(0, i + 1).join('/');
        let child = node.children!.get(part);
        if (!child) {
          child = { name: part, path: childPath, children: isLeaf ? undefined : new Map() };
          node.children!.set(part, child);
        } else if (!isLeaf && !child.children) {
          child.children = new Map();
        }
        node = child;
      });
    }
    clear(treeEl);
    const main = mainFile();
    const walk = (node: TreeNode, depth: number) => {
      const children = [...node.children!.values()].sort(
        (a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name),
      );
      for (const child of children) {
        const isDir = !!child.children;
        const isCollapsed = isDir && collapsed.has(child.path);
        const more = h('button', { class: 'row-more', 'aria-label': `${child.name} のメニュー`, title: 'メニュー' }, '⋯');
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          showMenu(more, isDir ? folderMenu(child.path) : fileMenu(child.path));
        });
        const row = h(
          'div',
          {
            class: 'row' + (child.path === selected ? ' selected' : ''),
            role: 'treeitem',
            tabIndex: 0,
            title: child.path,
            style: `padding-left:${8 + depth * 14}px`,
          },
          h('span', { class: 'row-icon' }, isDir ? (isCollapsed ? '▸' : '▾') : fileIcon(child.name)),
          h('span', { class: 'row-name' }, child.name),
          !isDir && child.path === main ? h('span', { class: 'badge', title: 'コンパイルの起点になるファイル' }, 'main') : null,
          more,
        );
        const activate = () => {
          if (isDir) {
            if (isCollapsed) collapsed.delete(child.path);
            else collapsed.add(child.path);
            renderTree();
          } else {
            select(child.path, { focus: true });
            setView('editor');
          }
        };
        row.addEventListener('click', activate);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
        treeEl.append(row);
        if (isDir && !isCollapsed) walk(child, depth + 1);
      }
    };
    walk(rootNode, 0);
    if (treeEl.childElementCount === 0) treeEl.append(h('p', { class: 'muted tree-empty' }, 'ファイルがありません'));
  }

  function fileMenu(path: string): MenuItem[] {
    const items: MenuItem[] = [{ label: '名前を変更 / 移動', action: () => void renameEntry(path) }];
    if (files.has(path) && /\.(tex|ltx)$/i.test(path) && path !== mainFile()) {
      items.push({ label: 'メインファイルに設定', action: () => settings.set('mainFile', path) });
    }
    items.push({ label: 'ダウンロード', action: () => void downloadEntry(path) });
    items.push({ label: '削除', danger: true, action: () => void deleteEntries([path], path) });
    return items;
  }

  function folderMenu(path: string): MenuItem[] {
    const inside = () => allPaths().filter((p) => p.startsWith(path + '/'));
    return [
      { label: 'ここに新規ファイル', action: () => void createFile(path + '/') },
      { label: 'フォルダ名を変更', action: () => void renameFolder(path) },
      { label: 'フォルダを削除', danger: true, action: () => void deleteEntries(inside(), path + '/') },
    ];
  }

  /** A path may not collide with an existing entry or sit above/below one. */
  function conflict(path: string, ignore: Set<string> = new Set()): string | null {
    for (const other of allPaths()) {
      if (ignore.has(other)) continue;
      if (other === path) return `「${path}」は既に存在します`;
      if (other.startsWith(path + '/')) return `「${path}」という名前のフォルダが既に存在します`;
      if (path.startsWith(other + '/')) return `「${other}」はファイルなので、その中には作成できません`;
    }
    return null;
  }

  async function createFile(dir = dirOf(selected)): Promise<void> {
    const input = await promptDialog({
      title: '新規ファイル',
      label: '「figures/plot.tex」のように / で区切るとフォルダを作成できます。',
      value: dir + 'untitled.tex',
      selectStem: true,
      okLabel: '作成',
    });
    if (input === null) return;
    const path = normalizePath(input);
    if (!path) return toast('ファイル名が正しくありません', 'error');
    const problem = conflict(path);
    if (problem) return toast(problem, 'error');
    files.set(path, new Y.Text(''));
    select(path, { focus: true });
  }

  function movePaths(moves: [string, string][]): void {
    doc.transact(() => {
      for (const [from, to] of moves) {
        const text = files.get(from);
        const asset = assets.get(from);
        if (text) {
          const content = text.toString();
          files.delete(from);
          files.set(to, new Y.Text(content));
        } else if (asset) {
          assets.delete(from);
          assets.set(to, { ...asset });
        }
        if (mainFile() === from) settings.set('mainFile', to);
      }
    });
    const moved = moves.find(([from]) => from === selected);
    if (moved) select(moved[1]);
  }

  async function renameEntry(path: string): Promise<void> {
    const input = await promptDialog({ title: '名前を変更 / 移動', value: path, selectStem: true, okLabel: '変更' });
    if (input === null) return;
    const next = normalizePath(input);
    if (!next) return toast('ファイル名が正しくありません', 'error');
    if (next === path) return;
    const problem = conflict(next, new Set([path]));
    if (problem) return toast(problem, 'error');
    movePaths([[path, next]]);
  }

  async function renameFolder(path: string): Promise<void> {
    const input = await promptDialog({ title: 'フォルダ名を変更', value: path, okLabel: '変更' });
    if (input === null) return;
    const next = normalizePath(input);
    if (!next) return toast('フォルダ名が正しくありません', 'error');
    if (next === path) return;
    const inside = allPaths().filter((p) => p.startsWith(path + '/'));
    const ignore = new Set(inside);
    const moves = inside.map((p): [string, string] => [p, next + p.slice(path.length)]);
    for (const [, to] of moves) {
      const problem = conflict(to, ignore);
      if (problem) return toast(problem, 'error');
    }
    movePaths(moves);
  }

  async function deleteEntries(paths: string[], label: string): Promise<void> {
    if (paths.length === 0) return;
    const message = paths.length === 1 ? `「${paths[0]}」を削除します。` : `「${label}」内の ${paths.length} 個のファイルを削除します。`;
    if (!(await confirmDialog('削除しますか？', message + ' 共同編集者の画面からも削除されます。', '削除', true))) return;
    doc.transact(() => {
      for (const p of paths) {
        files.delete(p);
        assets.delete(p);
      }
    });
  }

  async function downloadEntry(path: string): Promise<void> {
    const name = path.split('/').pop()!;
    const text = files.get(path);
    if (text) return downloadBlob(new Blob([text.toString()], { type: 'text/plain' }), name);
    const asset = assets.get(path);
    if (!asset) return;
    const res = await fetch(`${api}/blob/${asset.id}`);
    if (!res.ok) return toast('ダウンロードに失敗しました', 'error');
    downloadBlob(await res.blob(), name);
  }

  // -------------------------------------------------------------- uploads
  function decodeText(bytes: Uint8Array): string | null {
    if (bytes.length > MAX_TEXT_BYTES) return null;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return text.includes('\0') ? null : text.replace(/\r\n/g, '\n');
    } catch {
      return null;
    }
  }

  /** Add or overwrite one file; returns the path it was stored at, or null when rejected. */
  async function addFile(rawPath: string, bytes: Uint8Array): Promise<string | null> {
    const path = normalizePath(rawPath);
    if (!path) return null;
    const problem = conflict(path, new Set([path]));
    if (problem) {
      toast(problem, 'error');
      return null;
    }
    const text = isTextPath(path) ? decodeText(bytes) : null;
    if (text !== null) {
      doc.transact(() => {
        assets.delete(path);
        const existing = files.get(path);
        if (existing) {
          // Replace in place so open editors stay attached to the same Y.Text.
          existing.delete(0, existing.length);
          existing.insert(0, text);
        } else {
          files.set(path, new Y.Text(text));
        }
      });
      return path;
    }
    const blobId = randomId();
    const res = await fetch(`${api}/blob/${blobId}`, { method: 'PUT', body: bytes as BodyInit });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: string } | null;
      toast(`${path}: ${err?.error ?? 'アップロードに失敗しました'}`, 'error');
      return null;
    }
    doc.transact(() => {
      files.delete(path);
      assets.set(path, { id: blobId, size: bytes.length });
    });
    return path;
  }

  async function uploadFiles(list: { path: string; file: File }[], dir = dirOf(selected)): Promise<void> {
    if (list.length === 0) return;
    toast(`${list.length} 個のファイルをアップロード中…`);
    let done = 0;
    let last: string | null = null;
    for (const { path, file } of list) {
      const stored = await addFile(dir + path, new Uint8Array(await file.arrayBuffer()));
      if (stored) {
        done++;
        last = stored;
      }
    }
    if (done > 0) toast(`${done} 個のファイルを追加しました`);
    if (list.length === 1 && last) select(last);
  }

  async function importZip(file: File): Promise<void> {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    } catch {
      return toast('ZIP ファイルを読み込めませんでした', 'error');
    }
    let names = Object.keys(entries).filter((n) => !n.endsWith('/') && !n.startsWith('__MACOSX/') && !n.endsWith('.DS_Store'));
    // GitHub / Overleaf style archives wrap everything in one top-level folder: unwrap it.
    const top = names[0]?.split('/')[0];
    const strip = names.length > 0 && names.every((n) => n.startsWith(top + '/')) ? top!.length + 1 : 0;
    toast(`${names.length} 個のファイルを展開中…`);
    let done = 0;
    for (const name of names) {
      if (await addFile(name.slice(strip), entries[name])) done++;
    }
    toast(`${done} 個のファイルをインポートしました`);
    // An imported project usually brings its own main file.
    if (!files.has(mainFile())) {
      const candidate =
        [...files.keys()].find((p) => /\.tex$/i.test(p) && /\\documentclass/.test(files.get(p)!.toString())) ?? null;
      if (candidate) settings.set('mainFile', candidate);
    }
  }

  async function exportZip(): Promise<void> {
    toast('ZIP を作成中…');
    const out: Record<string, Uint8Array> = {};
    for (const [path, text] of files) out[path] = strToU8(text.toString());
    for (const [path, asset] of assets) {
      const res = await fetch(`${api}/blob/${asset.id}`);
      if (res.ok) out[path] = new Uint8Array(await res.arrayBuffer());
    }
    const zipped = zipSync(out, { level: 6 });
    downloadBlob(new Blob([zipped as BlobPart], { type: 'application/zip' }), `${safeName(settings.get('name'))}.zip`);
  }

  fileInput.addEventListener('change', () => {
    const list = [...(fileInput.files ?? [])].map((file) => ({ path: file.name, file }));
    fileInput.value = '';
    void uploadFiles(list);
  });
  zipInput.addEventListener('change', () => {
    const file = zipInput.files?.[0];
    zipInput.value = '';
    if (file) void importZip(file);
  });
  sidebar.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      sidebar.classList.add('drop');
    }
  });
  sidebar.addEventListener('dragleave', () => sidebar.classList.remove('drop'));
  sidebar.addEventListener('drop', (e) => {
    e.preventDefault();
    sidebar.classList.remove('drop');
    const dropped = [...(e.dataTransfer?.files ?? [])];
    if (dropped.length === 1 && /\.zip$/i.test(dropped[0].name)) void importZip(dropped[0]);
    else void uploadFiles(dropped.map((file) => ({ path: file.name, file })), '');
  });

  // -------------------------------------------------------------- compile
  let requesting = false;
  let autoCompile = store.get<boolean>('wl:auto', false);
  let autoTimer = 0;
  let dirty = false;
  let shownVersion = -1;
  let problems: Problem[] = [];
  let outputTab: 'pdf' | 'log' = 'pdf';

  const buildState = () => build.toJSON() as Partial<BuildState>;
  const isCompiling = () => {
    const b = buildState();
    return requesting || (b.status === 'compiling' && Date.now() - (b.startedAt ?? 0) < STALE_COMPILE_MS);
  };

  async function compile(clean = false): Promise<void> {
    if (isCompiling()) {
      dirty = true;
      return;
    }
    dirty = false;
    requesting = true;
    renderBuild();
    try {
      const res = await fetch(`${api}/compile`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ by: user.name, clean }),
      });
      if (!res.ok && res.status !== 409) toast('コンパイルの開始に失敗しました', 'error');
    } catch {
      toast('サーバーに接続できませんでした', 'error');
    } finally {
      requesting = false;
      renderBuild();
    }
  }

  function renderBuild(): void {
    const b = buildState();
    const compiling = isCompiling();
    compileBtn.disabled = compiling;
    compileBtn.textContent = compiling ? 'コンパイル中…' : 'コンパイル';
    compileBtn.classList.toggle('busy', compiling);
    const errors = problems.filter((p) => p.level === 'error').length;
    const warnings = problems.length - errors;
    logTab.replaceChildren('ログ');
    if (errors) logTab.append(h('span', { class: 'count error' }, String(errors)));
    if (warnings) logTab.append(h('span', { class: 'count warning' }, String(warnings)));
    statusEl.dataset.status = compiling ? 'compiling' : (b.status ?? 'idle');
    if (compiling) statusEl.textContent = b.by && !requesting ? `${b.by} がコンパイル中…` : 'コンパイル中…';
    else if (b.status === 'success') statusEl.textContent = `成功 · ${((b.durationMs ?? 0) / 1000).toFixed(1)} 秒`;
    else if (b.status === 'error') statusEl.textContent = b.message || 'エラー';
    else statusEl.textContent = '';
  }

  function showOutputTab(tab: 'pdf' | 'log'): void {
    outputTab = tab;
    pdfTab.classList.toggle('active', tab === 'pdf');
    logTab.classList.toggle('active', tab === 'log');
    logHost.hidden = tab !== 'log';
    pdfHost.hidden = tab !== 'pdf' || !pdf.hasDocument;
    pdfEmpty.hidden = tab !== 'pdf' || pdf.hasDocument;
    pdfTools.hidden = tab !== 'pdf';
  }
  pdfTab.onclick = () => showOutputTab('pdf');
  logTab.onclick = () => showOutputTab('log');

  function renderLog(log: string, output: string): void {
    problems = parseLog(log || output);
    clear(logHost);
    if (problems.length > 0) {
      const list = h('ul', { class: 'problems' });
      for (const p of problems) {
        const target = p.file ? normalizePath(p.file) : null;
        const canJump = target !== null && files.has(target) && p.line !== undefined;
        const where = p.file ? `${p.file}${p.line ? ':' + p.line : ''}` : p.line ? `${p.line} 行目` : '';
        const item = h(
          'li',
          { class: `problem ${p.level}` + (canJump ? ' jump' : ''), tabIndex: canJump ? 0 : undefined },
          h('span', { class: 'problem-level' }, p.level === 'error' ? 'エラー' : '警告'),
          h('span', { class: 'problem-message' }, p.message),
          where ? h('span', { class: 'problem-where' }, where) : null,
        );
        if (canJump) {
          const jump = () => {
            select(target!);
            editor.gotoLine(p.line!);
            setView('editor');
          };
          item.addEventListener('click', jump);
          item.addEventListener('keydown', (e) => e.key === 'Enter' && jump());
        }
        list.append(item);
      }
      logHost.append(list);
    }
    if (log) logHost.append(h('h3', { class: 'log-title' }, 'TeX ログ'), h('pre', { class: 'log' }, log));
    if (output) logHost.append(h('h3', { class: 'log-title' }, 'latexmk の出力'), h('pre', { class: 'log' }, output));
    if (!log && !output) logHost.append(h('p', { class: 'muted pad' }, 'ログはまだありません。'));
  }

  async function loadOutput(): Promise<void> {
    const b = buildState();
    const version = b.version ?? 0;
    if (version === shownVersion || version === 0) return;
    shownVersion = version;
    const [pdfRes, logRes] = await Promise.all([
      b.hasPdf ? fetch(`${api}/pdf?v=${version}`) : Promise.resolve(null),
      fetch(`${api}/log?v=${version}`),
    ]);
    if (logRes.ok) {
      const { log, output } = (await logRes.json()) as { log: string; output: string };
      renderLog(log, output);
    }
    let pdfOk = false;
    if (pdfRes?.ok) {
      try {
        await pdf.load(await pdfRes.arrayBuffer());
        pdfOk = true;
      } catch (err) {
        console.error(err);
        toast('PDF を表示できませんでした', 'error');
      }
    }
    // Stay on the PDF when there is one; jump to the log only when a build left nothing to show.
    showOutputTab(b.status === 'error' && !pdfOk ? 'log' : outputTab);
    renderBuild();
  }

  compileBtn.onclick = () => void compile();
  compileMenuBtn.onclick = () =>
    showMenu(compileMenuBtn, [
      {
        label: `自動コンパイル: ${autoCompile ? 'オン ✓' : 'オフ'}`,
        action: () => {
          autoCompile = !autoCompile;
          store.set('wl:auto', autoCompile);
          toast(`自動コンパイルを${autoCompile ? 'オン' : 'オフ'}にしました`);
        },
      },
      { label: 'キャッシュを消して再コンパイル', action: () => void compile(true) },
    ]);

  // ---------------------------------------------------------------- topbar
  nameInput.addEventListener('change', () => {
    const name = nameInput.value.trim();
    if (name) settings.set('name', name);
    else nameInput.value = settings.get('name') ?? '';
  });
  nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && nameInput.blur());
  engineSelect.addEventListener('change', () => settings.set('engine', engineSelect.value));
  shareBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast('共有リンクをコピーしました。このリンクを知っている人は誰でも編集できます。');
    } catch {
      await promptDialog({ title: '共有リンク', label: 'このリンクを知っている人は誰でも編集できます。', value: location.href });
    }
  };
  projectMenuBtn.onclick = () =>
    showMenu(projectMenuBtn, [
      { label: 'ソースを ZIP でダウンロード', action: () => void exportZip() },
      { label: 'ZIP をインポート', action: () => zipInput.click() },
      { label: '表示名を変更', action: () => void changeUserName() },
    ]);

  async function changeUserName(): Promise<void> {
    const name = (await promptDialog({ title: '表示名を変更', label: '共同編集者に表示される名前です。', value: user.name }))?.trim();
    if (!name) return;
    user.name = name.slice(0, 40);
    setUserName(user.name);
    awareness.setLocalStateField('user', { name: user.name, color: user.color, colorLight: user.color + '33' });
  }

  function renderUsers(): void {
    clear(usersEl);
    const states = [...awareness.getStates().entries()].filter(([, s]) => s.user);
    states.sort(([a], [b]) => Number(b === doc.clientID) - Number(a === doc.clientID));
    for (const [clientId, state] of states.slice(0, 8)) {
      const u = state.user as { name: string; color: string };
      const me = clientId === doc.clientID;
      usersEl.append(
        h('button', {
          class: 'avatar' + (me ? ' me' : ''),
          style: `background:${u.color}`,
          title: me ? `${u.name} (自分) — クリックで名前を変更` : u.name,
          'aria-label': u.name,
          onclick: me ? () => void changeUserName() : undefined,
        }, [...u.name][0]?.toUpperCase() ?? '?'),
      );
    }
    if (states.length > 8) usersEl.append(h('span', { class: 'muted' }, `+${states.length - 8}`));
  }

  function renderSettings(): void {
    const name = settings.get('name') ?? '';
    if (document.activeElement !== nameInput) nameInput.value = name;
    document.title = name ? `${name} — web-latex` : 'web-latex';
    engineSelect.value = (ENGINES as readonly string[]).includes(settings.get('engine') ?? '') ? (settings.get('engine') as Engine) : 'pdflatex';
    pdfDownload.download = `${safeName(name)}.pdf`;
    rememberProject(id, name);
  }

  // -------------------------------------------------------------- wiring
  provider.on('status', ({ status }: { status: string }) => {
    connEl.hidden = status === 'connected';
  });
  awareness.on('change', renderUsers);

  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    loading.remove();
    renderSettings();
    renderUsers();
    const last = store.get<string | null>(`wl:last:${id}`, null);
    select(last && exists(last) ? last : exists(mainFile()) ? mainFile() : (allPaths()[0] ?? null));
    showOutputTab('pdf');
    renderBuild();

    const onEntries = () => {
      if (selected && !exists(selected)) select(null);
      else if (selected && files.get(selected) && files.get(selected) !== editor.openText) select(selected);
      else renderTree();
    };
    files.observe(onEntries);
    assets.observe(onEntries);
    settings.observe(() => {
      renderSettings();
      renderTree();
    });
    build.observe(() => {
      renderBuild();
      void loadOutput();
      if (!isCompiling() && dirty && autoCompile) void compile();
    });
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      if (!tr.local || !autoCompile || tr.changed.size === 0) return;
      clearTimeout(autoTimer);
      autoTimer = window.setTimeout(() => void compile(), 2000);
    });

    // First visit to a project that has never been built: show something right away.
    const b = buildState();
    if ((b.version ?? 0) === 0 && !isCompiling()) void compile();
    else void loadOutput();
  };
  if (provider.synced) start();
  else provider.once('sync', start);
}

function fileIcon(name: string): string {
  if (/\.(tex|ltx|sty|cls)$/i.test(name)) return 'T';
  if (/\.bib$/i.test(name)) return '❝';
  if (/\.(png|jpe?g|gif|webp|bmp|svg|eps)$/i.test(name)) return '▣';
  if (/\.pdf$/i.test(name)) return '▤';
  return '≡';
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function safeName(name: string | undefined): string {
  return (name ?? '').replace(/[\\/:*?"<>|\0-\x1f]/g, '_').trim() || 'project';
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}
