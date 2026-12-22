import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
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
  type Role,
} from '../shared/protocol';
import { clear, confirmDialog, downloadBlob, h, promptDialog, showMenu, toast, type MenuItem } from './dom';
import { Editor } from './editor';
import { PdfView, type PdfPoint } from './pdfview';
import { hintFor, parseLog, type Problem } from './logparse';
import { openPalette } from './palette';
import { openHistory } from './history';
import { openSearch } from './search';
import { openShare } from './share';
import { loadPrefs, openPrefs, setPref } from './prefs';
import { createReview } from './review';
import { openSymbols } from './symbols';
import { openInsertMenu } from './insert';
import { setImageResolver } from './visual';
import { putHandoff, takeHandoff } from './handoff';
import { countWords } from './wordcount';
import { colorFor, store, type User } from './storage';

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const STALE_COMPILE_MS = 15 * 60 * 1000;

interface TreeNode {
  name: string;
  path: string;
  children?: Map<string, TreeNode>;
}

function forgetLocalCopy(id: string): void {
  try {
    indexedDB.deleteDatabase(`wl:${id}`);
  } catch {
    /* storage unavailable */
  }
}

export async function openProject(root: HTMLElement, id: string, user: User): Promise<void> {
  const api = `/api/projects/${id}`;
  const info = await fetch(`${api}/info`).catch(() => null);
  if (!info) {
    root.replaceChildren(
      h(
        'div',
        { class: 'center-message' },
        h('h1', null, 'サーバーに接続できません'),
        h('p', { class: 'muted' }, 'ネットワークを確認して、もう一度お試しください。'),
        h('button', { class: 'btn primary', onclick: () => location.reload() }, '再読み込み'),
      ),
    );
    return;
  }
  if (info.status === 410) {
    const state = (await info.json().catch(() => ({}))) as { role?: Role; name?: string };
    const restore = h('button', { class: 'btn primary' }, '復元する');
    restore.onclick = async () => {
      const r = await fetch(`${api}/restore`, { method: 'POST' }).catch(() => null);
      if (r?.ok) location.reload();
      else toast('復元できませんでした', 'error');
    };
    root.replaceChildren(
      h(
        'div',
        { class: 'center-message' },
        h('h1', null, 'このプロジェクトはゴミ箱にあります'),
        h('p', { class: 'muted' }, state.role === 'owner' ? `「${state.name ?? ''}」は 30 日後に完全に削除されます。` : 'オーナーが削除しました。'),
        h('div', { class: 'empty-actions' }, state.role === 'owner' ? restore : null, h('a', { class: 'btn', href: '/' }, 'ホームへ戻る')),
      ),
    );
    return;
  }
  if (!info.ok) {
    if (info.status === 403 || info.status === 404) forgetLocalCopy(id);
    root.replaceChildren(
      h(
        'div',
        { class: 'center-message' },
        h('h1', null, info.status === 404 ? 'プロジェクトが見つかりません' : info.status === 403 ? 'このプロジェクトへのアクセス権がありません' : '読み込みに失敗しました'),
        h('p', { class: 'muted' }, info.status === 403 ? 'オーナーに招待を依頼してください。' : 'URL が正しいか、削除されていないか確認してください。'),
        h('a', { class: 'btn primary', href: '/' }, 'ホームへ戻る'),
      ),
    );
    return;
  }

  const role = ((await info.json()) as { role: Role }).role;
  const canEdit = role !== 'view';
  // Editors will compile soon: start the sandbox while the editor is still loading.
  if (canEdit) void fetch(`${api}/warm`, { method: 'POST' }).catch(() => {});

  // ------------------------------------------------------------- document
  const doc = new Y.Doc();
  const files = doc.getMap<Y.Text>(Y_FILES);
  const assets = doc.getMap<AssetRef>(Y_ASSETS);
  const settings = doc.getMap<string>(Y_SETTINGS);
  const build = doc.getMap<unknown>(Y_BUILD);
  const wsBase = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/projects/${id}`;
  // A local copy of the document: edits made while offline survive closing the tab, and are
  // merged with everyone else's the next time the project is opened with a connection.
  const local = canEdit ? new IndexeddbPersistence(`wl:${id}`, doc) : null;
  // Viewers keep nothing on the device, and a copy left from when they could edit is dropped.
  if (!canEdit) forgetLocalCopy(id);
  const provider = new WebsocketProvider(wsBase, 'ws', doc);
  const awareness = provider.awareness;
  const color = colorFor(user);
  awareness.setLocalStateField('user', { name: user.name, color, colorLight: color + '33' });

  // ------------------------------------------------------------- skeleton
  const nameInput = h('input', { class: 'project-name', 'aria-label': 'プロジェクト名', spellcheck: false, maxLength: 200 });
  const usersEl = h('div', { class: 'users' });
  const connEl = h('span', { class: 'conn', role: 'status' }, '');
  const engineSelect = h(
    'select',
    { class: 'select', 'aria-label': 'エンジン', title: 'LaTeX エンジン', disabled: !canEdit },
    ...ENGINES.map((e) => h('option', { value: e }, ENGINE_LABELS[e])),
  );
  const compileBtn = h('button', { class: 'btn primary compile', title: 'コンパイル (Ctrl/⌘ + S)' }, 'コンパイル');
  const compileMenuBtn = h('button', { class: 'btn primary compile-more', 'aria-label': 'コンパイルのオプション' }, '▾');
  const projectMenuBtn = h('button', { class: 'btn icon', 'aria-label': 'プロジェクトメニュー', title: 'メニュー' }, '⋯');
  const shareBtn = h('button', { class: 'btn' }, '共有');
  const reviewBtn = h('button', { class: 'btn', title: 'チャットとコメント' }, 'レビュー');

  // Figures in the visual mode: find the uploaded image a path refers to, the way LaTeX would.
  setImageResolver((path) => {
    const base = dirOf(mainFile());
    for (const prefix of [base, '']) {
      for (const ext of ['', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp']) {
        const candidate = normalizePath(prefix + path + ext);
        const asset = candidate ? assets.get(candidate) : undefined;
        if (asset && /\.(png|jpe?g|gif|svg|webp)$/i.test(candidate!)) return `${api}/blob/${asset.id}?name=${encodeURIComponent(candidate!)}`;
      }
    }
    return null;
  });

  const review = createReview({
    doc,
    me: { name: user.name, color },
    canEdit,
    tracking: () => settings.get('trackChanges') === (true as unknown as string),
    setTracking: (on) => (settings as Y.Map<unknown>).set('trackChanges', on),
    textOf: (path) => files.get(path),
    reveal: (thread) => {
      if (!files.has(thread.path)) return toast('このコメントのファイルは削除されています', 'error');
      select(thread.path);
      const at = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(thread.start), doc);
      if (at) editor.gotoIndex(at.index);
      setView('editor');
    },
    onUnread: (count) => reviewBtn.replaceChildren('レビュー', ...(count ? [h('span', { class: 'count' }, String(count))] : [])),
    lastSeen: () => store.get<number>(`wl:chat:${id}`, 0),
    markSeen: (at) => store.set(`wl:chat:${id}`, at),
  });
  const refreshMarks = () => {
    if (selected && files.has(selected)) editor.setMarks(review.marks(selected));
  };
  review.threads.observe(() => refreshMarks());
  review.changes.observe(() => refreshMarks());
  reviewBtn.onclick = () => review.toggle();
  const addComment = async () => {
    const text = selected ? files.get(selected) : undefined;
    const { from, to } = editor.selection();
    if (!text || from === to) return toast('コメントを付ける部分を選択してください');
    const comment = await promptDialog({ title: 'コメントを追加', label: `「${text.toString().slice(from, to).replace(/\s+/g, ' ').slice(0, 60)}」について`, okLabel: '追加' });
    if (comment?.trim()) review.add(selected!, text, from, to, comment.trim());
  };

  const titleEl = h('h1', { class: 'sr-only' }, 'プロジェクト');
  const treeEl = h('div', { class: 'tree', role: 'tree' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  const zipInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  const outlineList = h('div', { class: 'outline-list' });
  const outlineEl = h('div', { class: 'outline', hidden: true }, h('div', { class: 'pane-head' }, h('span', { class: 'pane-title' }, 'アウトライン')), outlineList);
  const sidebar = h(
    'aside',
    { class: 'sidebar', 'aria-label': 'ファイル' },
    h(
      'div',
      { class: 'pane-head' },
      h('span', { class: 'pane-title' }, 'ファイル'),
      h('button', { class: 'btn icon small write', title: '新規ファイル', 'aria-label': '新規ファイル', onclick: () => void createFile() }, '＋'),
      h('button', { class: 'btn icon small write', title: 'アップロード', 'aria-label': 'アップロード', onclick: () => fileInput.click() }, '⤒'),
    ),
    treeEl,
    outlineEl,
    fileInput,
    zipInput,
  );

  const pathEl = h('span', { class: 'pane-title path' }, '');
  const editorHost = h('div', { class: 'editor-host' });
  const previewHost = h('div', { class: 'preview-host', hidden: true });
  const presenceEl = h('span', { class: 'presence' });
  const trackingEl = h('button', { class: 'tracking', hidden: true, title: '編集は提案として記録されます。クリックで一覧を開きます。' }, '変更を記録中');
  const visualBtn = h('button', { class: 'btn small', title: '見出し・太字・数式などを整形して表示します（中身は LaTeX のままです）', 'aria-pressed': String(loadPrefs().visual) }, 'ビジュアル');
  visualBtn.onclick = () => {
    const on = !loadPrefs().visual;
    setPref('visual', on);
    visualBtn.setAttribute('aria-pressed', String(on));
  };
  const boldBtn = h('button', { class: 'btn icon small write', title: '太字 (Ctrl/⌘ + B)', 'aria-label': '太字', style: 'font-weight:800', onclick: () => editor.wrap('textbf') }, 'B');
  const italicBtn = h('button', { class: 'btn icon small write', title: '斜体 (Ctrl/⌘ + I)', 'aria-label': '斜体', style: 'font-style:italic;font-family:Georgia,serif', onclick: () => editor.wrap('textit') }, 'I');
  const insertBtn = h('button', { class: 'btn small write', title: '表・図・箇条書き・参照などを挿入', 'aria-haspopup': 'menu' }, '挿入 ▾');
  const symbolBtn = h('button', { class: 'btn icon small write', title: '記号を挿入', 'aria-label': '記号を挿入' }, 'Ω');
  const commentBtn = h('button', { class: 'btn small write', title: '選択した部分にコメント (Ctrl/⌘ + Alt + M)' }, 'コメント');
  const showInPdfBtn = h('button', { class: 'btn small', title: 'カーソル位置を PDF で表示 (Ctrl/⌘ + J)' }, 'PDF で表示 →');
  const editorPane = h('section', { class: 'editor-pane', 'aria-label': 'エディタ' }, h('div', { class: 'pane-head' }, pathEl, presenceEl, trackingEl, visualBtn, boldBtn, italicBtn, insertBtn, symbolBtn, commentBtn, showInPdfBtn), editorHost, previewHost);
  trackingEl.onclick = () => review.toggle(true, 'changes');
  const scanFiles = (pattern: RegExp, only: RegExp): string[] => {
    const found = new Set<string>();
    files.forEach((text, path) => {
      if (!only.test(path)) return;
      for (const m of text.toString().matchAll(pattern)) found.add(m[1].trim());
    });
    return [...found].sort();
  };
  insertBtn.onclick = () =>
    openInsertMenu(insertBtn, {
      insert: (text) => editor.insert(text),
      images: () => [...assets.keys()].filter((p) => /\.(png|jpe?g|pdf|eps|svg)$/i.test(p)).sort(),
      labels: () => scanFiles(/\\label\{([^}]+)\}/g, /\.tex$/i),
      citations: () => scanFiles(/@\w+\s*\{\s*([^,\s]+)\s*,/g, /\.bib$/i),
    });
  symbolBtn.onclick = () => openSymbols((command) => editor.insert(command));
  commentBtn.onclick = () => void addComment();

  const pdfTab = h('button', { class: 'tab active', role: 'tab', 'aria-selected': 'true' }, 'PDF');
  const logTab = h('button', { class: 'tab', role: 'tab', 'aria-selected': 'false' }, 'ログ');
  const statusEl = h('span', { class: 'build-status', role: 'status' });
  const zoomLabel = h('button', { class: 'btn small zoom-label', title: '幅に合わせる' }, '幅に合わせる');
  const zoomOut = h('button', { class: 'btn icon small', 'aria-label': '縮小', title: '縮小' }, '−');
  const zoomIn = h('button', { class: 'btn icon small', 'aria-label': '拡大', title: '拡大' }, '＋');
  const pdfDownload = h('a', { class: 'btn icon small', title: 'PDF をダウンロード', 'aria-label': 'PDF をダウンロード', href: `${api}/pdf` }, '⤓');
  const pageLabel = h('span', { class: 'page-label muted' });
  const pdfTools = h('div', { class: 'pdf-tools' }, pageLabel, zoomOut, zoomLabel, zoomIn, pdfDownload);
  const staleEl = h('div', { class: 'stale', hidden: true, role: 'status' });
  const pdfHost = h('div', { class: 'pdf-host', tabIndex: 0, role: 'region', 'aria-label': 'PDF プレビュー' });
  const pdfEmpty = h('div', { class: 'empty' }, 'まだ PDF がありません。「コンパイル」を押してください。');
  const logHost = h('div', { class: 'log-host', hidden: true, tabIndex: 0, role: 'region', 'aria-label': 'コンパイルログ' });
  const outputPane = h(
    'section',
    { class: 'output-pane', 'aria-label': '出力' },
    h('div', { class: 'pane-head' }, h('div', { class: 'tabs', role: 'tablist', 'aria-label': '出力の表示' }, pdfTab, logTab), statusEl, pdfTools),
    staleEl,
    pdfHost,
    pdfEmpty,
    logHost,
  );

  const splitA = h('div', { class: 'splitter', 'aria-hidden': 'true' });
  const splitB = h('div', { class: 'splitter', 'aria-hidden': 'true' });
  const loading = h('div', { class: 'loading' }, '接続中…');
  const mobileNav = h(
    'nav',
    { class: 'mobile-tabs', 'aria-label': '表示の切り替え' },
    ...(['files', 'editor', 'output'] as const).map((view) =>
      h('button', { dataset: { view }, onclick: () => setView(view) }, { files: 'ファイル', editor: 'エディタ', output: 'PDF' }[view]),
    ),
  );
  const app = h(
    'div',
    { class: 'project' + (canEdit ? '' : ' readonly'), dataset: { view: 'editor' } },
    h(
      'header',
      { class: 'topbar' },
      h('a', { class: 'logo', href: '/', title: 'ホーム', 'aria-label': 'ホームへ戻る' }, 'T'),
      titleEl,
      nameInput,
      canEdit ? null : h('span', { class: 'role-badge', title: 'このプロジェクトは閲覧のみできます' }, '閲覧のみ'),
      connEl,
      h('div', { class: 'spacer' }),
      usersEl,
      reviewBtn,
      shareBtn,
      projectMenuBtn,
      engineSelect,
      h('div', { class: 'compile-group write' }, compileBtn, compileMenuBtn),
    ),
    h('main', { class: 'workspace' }, sidebar, splitA, editorPane, splitB, outputPane, review.panel, loading),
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
  const scan = (pattern: RegExp, only?: RegExp): string[] => {
    const found = new Set<string>();
    for (const [path, text] of files) {
      if (only && !only.test(path)) continue;
      for (const m of text.toString().matchAll(pattern)) found.add(m[1]);
    }
    return [...found].sort();
  };
  const editor = new Editor(editorHost, awareness, {
    onCompile: () => void compile(),
    onShowInPdf: () => void showInPdf(),
    onThread: (threadId) => review.focusThread(threadId),
    onUserEdit: (edits) => {
      if (!canEdit || settings.get('trackChanges') !== (true as unknown as string)) return;
      const path = selected;
      const text = path ? files.get(path) : undefined;
      // Wait until the edit itself has reached the shared document, then anchor the suggestion to it.
      if (path && text) queueMicrotask(() => text === editor.openText && review.record(path, text, edits));
    },
    labels: () => scan(/\\label\{([^{}]+)\}/g, /\.(tex|ltx)$/i),
    citations: () => {
      const out: { key: string; detail?: string }[] = [];
      for (const [path, text] of files) {
        const source = text.toString();
        if (/\.bib$/i.test(path)) {
          for (const m of source.matchAll(/@(\w+)\s*\{\s*([^,\s{}]+)\s*,([^@]*)/g)) {
            if (/^(comment|string|preamble)$/i.test(m[1])) continue;
            const title = m[3].match(/\btitle\s*=\s*[{"](.*?)[}"]\s*,?\s*$/im)?.[1];
            const author = m[3].match(/\bauthor\s*=\s*[{"](.*?)[}"]\s*,?\s*$/im)?.[1];
            const clean = (v?: string) => v?.replace(/\\([a-zA-Z]+)/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
            out.push({ key: m[2], detail: [clean(author)?.split(/ and |,/)[0], clean(title)].filter(Boolean).join(' — ').slice(0, 70) });
          }
        } else if (/\.(tex|ltx)$/i.test(path)) {
          for (const m of source.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^{}]+)\}/g)) out.push({ key: m[1] });
        }
      }
      return out;
    },
    textFiles: () => [...files.keys()].sort(),
    assetFiles: () => [...assets.keys()].sort(),
    onImage: async (file) => {
      if (!canEdit) return null;
      const ext = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/\+.*/, '');
      const pasted = !file.name || /^image\.\w+$/.test(file.name);
      let name = pasted ? `pasted-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.${ext}` : file.name;
      const dir = allPaths().some((p) => p.startsWith('figures/')) || pasted ? 'figures/' : dirOf(selected);
      for (let n = 2; exists(dir + name); n++) name = name.replace(/(-\d+)?(\.\w+)$/, `-${n}$2`);
      return addFile(dir + name, new Uint8Array(await file.arrayBuffer()));
    },
  }, !canEdit);
  const pdf = new PdfView(pdfHost);
  pdf.onZoomChange = (label) => (zoomLabel.textContent = label);
  pdf.onPageChange = (page, total) => (pageLabel.textContent = total > 1 ? `${page} / ${total}` : '');
  pdf.onLocate = (point) => void locateSource(point);
  showInPdfBtn.onclick = () => void showInPdf();

  // ------------------------------------------------------------- SyncTeX
  async function synctex(body: Record<string, unknown>): Promise<Record<string, number | string> | null> {
    try {
      const res = await fetch(`${api}/synctex`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = (await res.json()) as { result: Record<string, number | string> | null; asleep?: boolean };
      if (!data.result) toast(data.asleep ? '位置情報が古くなっています。もう一度コンパイルしてからお試しください。' : '対応する位置が見つかりませんでした');
      return data.result;
    } catch {
      toast('サーバーに接続できませんでした', 'error');
      return null;
    }
  }

  /** PDF -> source: double-click in the PDF. */
  async function locateSource(point: PdfPoint): Promise<void> {
    const hit = await synctex({ mode: 'edit', ...point });
    if (!hit) return;
    const target = normalizePath(String(hit.file));
    if (!target || !files.has(target)) return toast(`${hit.file} はこのプロジェクトのファイルではありません`);
    select(target);
    editor.gotoLine(Number(hit.line), Number(hit.column));
    setView('editor');
  }

  /** Source -> PDF: where the cursor line ended up on the page. */
  async function showInPdf(): Promise<void> {
    if (!selected || !files.has(selected)) return;
    if (!pdf.hasDocument) return toast('先にコンパイルしてください');
    const hit = await synctex({ mode: 'view', file: selected, ...editor.cursor() });
    if (!hit) return;
    showOutputTab('pdf');
    setView('output');
    pdf.reveal({ page: Number(hit.page), x: Number(hit.h), y: Number(hit.v), height: Number(hit.height) });
  }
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
      refreshMarks();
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
    awareness.setLocalStateField('file', path);
    showInPdfBtn.hidden = !text;
    applyProblems();
    watchOutline(text ?? null);
    renderTree();
    renderPresence();
  }

  /** Errors and warnings of the last compile, drawn on the lines of the open file. */
  function applyProblems(): void {
    if (!selected || !files.has(selected)) return;
    editor.setProblems(
      problems
        .filter((p) => p.line !== undefined && p.file !== undefined && normalizePath(p.file) === selected)
        .map((p) => ({ line: p.line!, level: p.level, message: [p.message, hintFor(p.message)].filter(Boolean).join('\n') })),
    );
  }

  // -------------------------------------------------------------- outline
  let outlineText: Y.Text | null = null;
  let outlineTimer = 0;
  const outlineObserver = () => {
    clearTimeout(outlineTimer);
    outlineTimer = window.setTimeout(renderOutline, 400);
  };
  function watchOutline(text: Y.Text | null): void {
    if (outlineText === text) return;
    outlineText?.unobserve(outlineObserver);
    outlineText = text;
    outlineText?.observe(outlineObserver);
    renderOutline();
  }
  function renderOutline(): void {
    clear(outlineList);
    const levels: Record<string, number> = { part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3 };
    const lines = outlineText ? outlineText.toString().split('\n') : [];
    lines.forEach((line, i) => {
      const m = line.match(/^\s*\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{(.*)\}?/);
      if (!m) return;
      const title = m[2].replace(/\}[^}]*$/, '').replace(/\\[a-zA-Z]+\{([^{}]*)\}/g, '$1').trim() || '(無題)';
      outlineList.append(
        h('button', {
          class: 'outline-item',
          style: `padding-left:${12 + levels[m[1]] * 12}px`,
          title,
          onclick: () => {
            editor.gotoLine(i + 1);
            setView('editor');
          },
        }, title),
      );
    });
    outlineEl.hidden = outlineList.childElementCount === 0;
  }

  // ------------------------------------------------------------- presence
  interface Peer {
    clientId: number;
    name: string;
    color: string;
    file: string | null;
    cursor: unknown;
  }
  function peers(): Peer[] {
    const out: Peer[] = [];
    for (const [clientId, state] of awareness.getStates()) {
      if (!state.user || clientId === doc.clientID) continue;
      out.push({ clientId, name: state.user.name, color: state.user.color, file: state.file ?? null, cursor: state.cursor?.head ?? null });
    }
    return out;
  }
  function follow(peer: Peer): void {
    if (!peer.file || !files.has(peer.file)) return toast(`${peer.name} はファイルを開いていません`);
    select(peer.file);
    setView('editor');
    const text = files.get(peer.file)!;
    const pos = peer.cursor ? Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(peer.cursor), doc) : null;
    if (pos && pos.type === text) editor.gotoIndex(pos.index);
  }
  let presenceKey = '';
  function renderPresence(): void {
    const all = peers();
    const here = all.filter((p) => p.file === selected && selected !== null);
    presenceEl.replaceChildren(...here.map((p) => h('span', { class: 'presence-chip', style: `background:${p.color}`, title: `${p.name} もこのファイルを開いています` }, p.name)));
    // The tree shows who is where; redraw it only when that actually changed.
    const key = all.map((p) => `${p.clientId}:${p.file}`).sort().join('|');
    if (key !== presenceKey) {
      presenceKey = key;
      renderTree();
    }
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
    const others = peers();
    const walk = (node: TreeNode, depth: number) => {
      const children = [...node.children!.values()].sort(
        (a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name),
      );
      for (const child of children) {
        const isDir = !!child.children;
        const isCollapsed = isDir && collapsed.has(child.path);
        const more = h('button', { class: 'row-more' + (isDir ? ' write' : ''), 'aria-label': `${child.name} のメニュー`, title: 'メニュー' }, '⋯');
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
            dataset: { path: child.path },
            'aria-expanded': isDir ? String(!isCollapsed) : undefined,
            'aria-selected': String(child.path === selected),
            style: `padding-left:${8 + depth * 14}px`,
          },
          h('span', { class: 'row-icon' }, isDir ? (isCollapsed ? '▸' : '▾') : fileIcon(child.name)),
          h('span', { class: 'row-name' }, child.name),
          !isDir && child.path === main ? h('span', { class: 'badge', title: 'コンパイルの起点になるファイル' }, 'main') : null,
          ...others
            .filter((p) => (isDir && isCollapsed ? p.file?.startsWith(child.path + '/') : p.file === child.path))
            .slice(0, 4)
            .map((p) => h('span', { class: 'dot', style: `background:${p.color}`, title: `${p.name} が編集中` })),
          more,
        );
        row.draggable = canEdit;
        row.addEventListener('dragstart', (e) => {
          e.dataTransfer?.setData('application/x-wl-path', child.path);
          e.dataTransfer!.effectAllowed = 'move';
        });
        if (isDir) {
          row.addEventListener('dragover', (e) => {
            if (!e.dataTransfer?.types.includes('application/x-wl-path')) return;
            e.preventDefault();
            e.stopPropagation();
            row.classList.add('drop-target');
          });
          row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
          row.addEventListener('drop', (e) => {
            const from = e.dataTransfer?.getData('application/x-wl-path');
            if (!from) return;
            e.preventDefault();
            e.stopPropagation();
            moveInto(from, child.path + '/');
          });
        }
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
          if (e.target !== row) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            // Arrow keys walk the visible rows, like a file manager.
            e.preventDefault();
            const rows = [...treeEl.querySelectorAll<HTMLElement>('.row')];
            rows[rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
          } else if (isDir && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
            e.preventDefault();
            if ((e.key === 'ArrowLeft') !== isCollapsed) {
              activate();
              treeEl.querySelector<HTMLElement>(`.row[data-path="${CSS.escape(child.path)}"]`)?.focus();
            }
          } else if (e.key === 'F2' && canEdit) {
            e.preventDefault();
            void (isDir ? renameFolder(child.path) : renameEntry(child.path));
          } else if (e.key === 'Delete' && canEdit) {
            e.preventDefault();
            void deleteEntries(isDir ? allPaths().filter((p) => p.startsWith(child.path + '/')) : [child.path], child.path);
          }
        });
        treeEl.append(row);
        if (isDir && !isCollapsed) walk(child, depth + 1);
      }
    };
    walk(rootNode, 0);
    if (treeEl.childElementCount === 0) treeEl.append(h('p', { class: 'muted tree-empty' }, 'ファイルがありません'));
  }

  /** Drag and drop inside the tree: move a file or a whole folder into `dir` ('' is the root). */
  function moveInto(from: string, dir: string): void {
    const name = from.split('/').pop()!;
    const to = dir + name;
    if (to === from || dir.startsWith(from + '/')) return;
    const inside = exists(from) ? [from] : allPaths().filter((p) => p.startsWith(from + '/'));
    const moves = inside.map((p): [string, string] => [p, to + p.slice(from.length)]);
    const ignore = new Set(inside);
    for (const [, target] of moves) {
      const problem = conflict(target, ignore);
      if (problem) return toast(problem, 'error');
    }
    movePaths(moves);
  }

  function fileMenu(path: string): MenuItem[] {
    if (!canEdit) return [{ label: 'ダウンロード', action: () => void downloadEntry(path) }];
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
          // Comments are anchored inside the text that is about to be replaced: note where they are.
          const anchors = review.anchors(from);
          files.delete(from);
          const fresh = new Y.Text(content);
          files.set(to, fresh);
          review.reanchor(from, to, fresh, anchors);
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

  /** A copy of this project's files as a new project of your own; history and sharing are not copied. */
  async function duplicateProject(): Promise<void> {
    const name = await promptDialog({ title: 'プロジェクトを複製', label: '新しいプロジェクトの名前', value: `${settings.get('name') ?? ''} のコピー`, okLabel: '複製' });
    if (!name?.trim()) return;
    toast('複製しています…');
    try {
      const zip = new Blob([(await buildZip()) as BlobPart], { type: 'application/zip' });
      const res = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim(), template: 'empty' }) });
      if (!res.ok) throw new Error(String(res.status));
      const { id: copy } = (await res.json()) as { id: string };
      await putHandoff(copy, { zip, engine: settings.get('engine') as Engine, mainFile: mainFile() });
      location.href = `/p/${copy}`;
    } catch {
      toast('複製できませんでした', 'error');
    }
  }

  async function buildZip(): Promise<Uint8Array> {
    const out: Record<string, Uint8Array> = {};
    for (const [path, text] of files) out[path] = strToU8(text.toString());
    for (const [path, asset] of assets) {
      const res = await fetch(`${api}/blob/${asset.id}`);
      if (res.ok) out[path] = new Uint8Array(await res.arrayBuffer());
    }
    return zipSync(out, { level: 6 });
  }

  async function exportZip(): Promise<void> {
    toast('ZIP を作成中…');
    downloadBlob(new Blob([(await buildZip()) as BlobPart], { type: 'application/zip' }), `${safeName(settings.get('name'))}.zip`);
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
  treeEl.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('application/x-wl-path')) e.preventDefault();
  });
  treeEl.addEventListener('drop', (e) => {
    const from = e.dataTransfer?.getData('application/x-wl-path');
    if (!from) return;
    e.preventDefault();
    moveInto(from, '');
  });
  sidebar.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      sidebar.classList.add('drop');
    }
  });
  sidebar.addEventListener('dragleave', () => sidebar.classList.remove('drop'));
  sidebar.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    sidebar.classList.remove('drop');
    const dropped = [...(e.dataTransfer?.files ?? [])];
    if (dropped.length === 1 && /\.zip$/i.test(dropped[0].name)) void importZip(dropped[0]);
    else void uploadFiles(dropped.map((file) => ({ path: file.name, file })), '');
  });

  // -------------------------------------------------------------- compile
  let requesting = false;
  let requestedAt = 0;
  let tick = 0;
  let shownPdfVersion = -1;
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
    if (!canEdit) return;
    if (isCompiling()) {
      dirty = true;
      return;
    }
    dirty = false;
    requesting = true;
    requestedAt = Date.now();
    renderBuild();
    try {
      const res = await fetch(`${api}/compile`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Tell the server which edits we have, so it compiles nothing older than what is on screen.
        body: JSON.stringify({ clean, seen: btoa(String.fromCharCode(...Y.encodeStateVector(doc))) }),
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
    if (compiling) {
      const seconds = Math.max(0, Math.round((Date.now() - (requesting ? requestedAt : (b.startedAt ?? Date.now()))) / 1000));
      const who = b.by && !requesting && b.by !== user.name ? `${b.by} がコンパイル中…` : 'コンパイル中…';
      // The sandbox sleeps when idle and takes a while to wake; say so rather than show a bare spinner.
      statusEl.textContent = `${who} ${seconds} 秒${seconds >= 8 ? '（しばらくぶりのコンパイルは環境の起動に時間がかかります）' : ''}`;
      if (!tick) tick = window.setInterval(renderBuild, 1000);
    } else if (tick) {
      clearInterval(tick);
      tick = 0;
    }
    // With no PDF yet, the big empty area says what is going on and what to do next.
    if (!pdf.hasDocument) {
      if (compiling) pdfEmpty.replaceChildren(h('div', null, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', null, 'コンパイルしています…'), h('p', { class: 'hint' }, '初回やしばらくぶりのときは、環境の起動に 1 分ほどかかることがあります。')));
      else if (b.status === 'error') {
        const hasLog = problems.length > 0;
        pdfEmpty.replaceChildren(
          h(
            'div',
            null,
            h('p', { class: 'empty-title' }, hasLog ? 'コンパイルに失敗しました' : (b.message || 'コンパイルに失敗しました')),
            h('p', { class: 'hint' }, hasLog ? 'ログでエラーの場所を確認できます。' : '少し待ってからもう一度お試しください。'),
            h(
              'div',
              { class: 'empty-actions' },
              hasLog ? h('button', { class: 'btn', onclick: () => showOutputTab('log') }, 'ログを見る') : null,
              canEdit ? h('button', { class: 'btn primary', onclick: () => void compile() }, 'もう一度コンパイル') : null,
            ),
          ),
        );
      } else pdfEmpty.replaceChildren(canEdit ? 'まだ PDF がありません。「コンパイル」を押してください。' : 'まだ PDF がありません。');
    }
    if (compiling) return;
    if (b.status === 'success' && warnings) statusEl.textContent = `成功（警告 ${warnings} 件）· ${((b.durationMs ?? 0) / 1000).toFixed(1)} 秒`;
    else if (b.status === 'success') statusEl.textContent = `成功 · ${((b.durationMs ?? 0) / 1000).toFixed(1)} 秒`;
    else if (b.status === 'error') statusEl.textContent = b.message || 'エラー';
    else statusEl.textContent = '';
    const stale = !compiling && b.status === 'error' && pdf.hasDocument && (b.pdfVersion ?? 0) < (b.version ?? 0);
    staleEl.hidden = !stale || outputTab !== 'pdf';
    if (stale) {
      staleEl.replaceChildren(
        '最新のコンパイルは失敗しました。表示中の PDF は前回成功したときのものです。',
        h('button', { class: 'link', onclick: () => showOutputTab('log') }, 'ログを見る'),
      );
    }
  }

  function showOutputTab(tab: 'pdf' | 'log'): void {
    outputTab = tab;
    pdfTab.classList.toggle('active', tab === 'pdf');
    pdfTab.setAttribute('aria-selected', String(tab === 'pdf'));
    logTab.setAttribute('aria-selected', String(tab === 'log'));
    logTab.classList.toggle('active', tab === 'log');
    logHost.hidden = tab !== 'log';
    pdfHost.hidden = tab !== 'pdf' || !pdf.hasDocument;
    pdfEmpty.hidden = tab !== 'pdf' || pdf.hasDocument;
    pdfTools.hidden = tab !== 'pdf';
    renderBuild();
  }
  pdfTab.onclick = () => showOutputTab('pdf');
  logTab.onclick = () => showOutputTab('log');

  function renderLog(log: string, output: string): void {
    problems = parseLog(log || output);
    clear(logHost);
    if (problems.length === 0 && (log || output)) {
      logHost.append(h('p', { class: 'log-clean' }, '✓ エラーや警告はありません。'));
    }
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
          h('span', { class: 'problem-message' }, p.message, hintFor(p.message) ? h('span', { class: 'problem-hint' }, hintFor(p.message)) : null),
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
    if (log) logHost.append(h('h2', { class: 'log-title' }, 'TeX ログ'), h('pre', { class: 'log' }, log));
    if (output) logHost.append(h('h2', { class: 'log-title' }, 'latexmk の出力'), h('pre', { class: 'log' }, output));
    if (!log && !output) logHost.append(h('p', { class: 'muted pad' }, 'ログはまだありません。'));
    applyProblems();
  }

  async function loadOutput(): Promise<void> {
    const b = buildState();
    const version = b.version ?? 0;
    if (version === shownVersion || version === 0) return;
    shownVersion = version;
    // Builds that failed without output leave the stored PDF untouched: no need to download it again.
    const pdfVersion = b.pdfVersion ?? (b.hasPdf ? version : 0);
    const needPdf = pdfVersion > 0 && pdfVersion !== shownPdfVersion;
    const [pdfRes, logRes] = await Promise.all([
      needPdf ? fetch(`${api}/pdf?v=${pdfVersion}`) : Promise.resolve(null),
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
        shownPdfVersion = pdfVersion;
        pdfOk = true;
      } catch (err) {
        console.error(err);
        toast('PDF を表示できませんでした', 'error');
      }
    }
    // Stay on the PDF when there is one; jump to the log only when a build left nothing to show.
    // A LaTeX error with nothing to show goes straight to the log; an infrastructure failure has no log to read.
    showOutputTab(b.status === 'error' && !pdfOk && !pdf.hasDocument && problems.length > 0 ? 'log' : outputTab);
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
      {
        label: `最初のエラーで停止: ${settings.get('haltOnError') ? 'オン ✓' : 'オフ'}`,
        action: () => (settings as Y.Map<unknown>).set('haltOnError', !settings.get('haltOnError')),
      },
      { label: 'キャッシュを消して再コンパイル', action: () => void compile(true) },
    ]);

  // ---------------------------------------------------------------- topbar
  nameInput.readOnly = !canEdit;
  nameInput.addEventListener('change', () => {
    const name = nameInput.value.trim();
    if (name) settings.set('name', name);
    else nameInput.value = settings.get('name') ?? '';
  });
  nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && nameInput.blur());
  engineSelect.addEventListener('change', () => settings.set('engine', engineSelect.value));
  shareBtn.onclick = () => void openShare(api, role);
  projectMenuBtn.onclick = () =>
    showMenu(projectMenuBtn, [
      { label: 'ファイルをすばやく開く (Ctrl/⌘ + P)', action: quickOpen },
      { label: 'プロジェクト内を検索 (Ctrl/⌘ + Shift + F)', action: searchProject },
      { label: '履歴', action: showHistory },
      { label: 'ソースを ZIP でダウンロード', action: () => void exportZip() },
      ...(canEdit ? [{ label: 'ZIP をインポート', action: () => zipInput.click() }] : []),
      { label: 'プロジェクトを複製', action: () => void duplicateProject() },
      { label: '文字数を数える', action: showWordCount },
      { label: '表示設定', action: openPrefs },
      { label: 'キーボードショートカット', action: showShortcuts },
      ...(role === 'owner' ? [{ label: 'プロジェクトを削除', danger: true, action: () => void deleteProject() }] : []),
    ]);

  async function deleteProject(): Promise<void> {
    const name = settings.get('name') ?? '';
    const typed = await promptDialog({
      title: 'プロジェクトを削除',
      label: `ゴミ箱に移動します。共同編集者は開けなくなり、30 日後に完全に削除されます。それまではホームの「ゴミ箱」から復元できます。確認のためプロジェクト名「${name}」を入力してください。`,
      okLabel: 'ゴミ箱に移動',
    });
    if (typed === null) return;
    if (typed.trim() !== name.trim()) return toast('プロジェクト名が一致しません', 'error');
    leaving = true;
    const res = await fetch(api, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) {
      leaving = false;
      return toast('削除できませんでした', 'error');
    }
    provider.destroy();
    await local?.clearData();
    location.href = '/';
  }

  function showWordCount(): void {
    const rows = [...files]
      .filter(([path]) => /\.(tex|ltx)$/i.test(path))
      .map(([path, text]) => ({ path, ...countWords(text.toString()) }))
      .sort((a, b) => a.path.localeCompare(b.path));
    const total = rows.reduce((sum, r) => ({ words: sum.words + r.words, chars: sum.chars + r.chars }), { words: 0, chars: 0 });
    const fmt = (n: number) => n.toLocaleString('ja-JP');
    const line = (label: string, r: { words: number; chars: number }, strong = false) =>
      h('tr', null, h(strong ? 'th' : 'td', { scope: strong ? 'row' : undefined }, label), h('td', { class: 'num' }, fmt(r.words)), h('td', { class: 'num' }, fmt(r.chars)));
    const dialog = h(
      'dialog',
      { class: 'dialog' },
      h('h2', null, '文字数'),
      h(
        'table',
        { class: 'count-table' },
        h('thead', null, h('tr', null, h('th', null, 'ファイル'), h('th', { class: 'num' }, '語数'), h('th', { class: 'num' }, '文字数'))),
        h('tbody', null, ...rows.map((r) => line(r.path, r)), line('合計', total, true)),
      ),
      h('p', { class: 'muted', style: 'font-size:12px' }, '本文のおおよその数です。コマンド・数式・コメントは除き、日本語は 1 文字を 1 語として数えます。'),
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn primary', onclick: () => dialog.close() }, '閉じる')),
    );
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
    document.body.append(dialog);
    dialog.showModal();
  }

  function searchProject(): void {
    openSearch(
      () => [...files].map(([path, text]): [string, string] => [path, text.toString()]),
      (hit) => {
        select(hit.path);
        editor.gotoLine(hit.line, hit.column);
        setView('editor');
      },
    );
  }

  function showHistory(): void {
    void openHistory({
      api,
      current: () => new Map([...files].map(([path, text]) => [path, text.toString()])),
      canRestore: canEdit,
      restore: (path, content) => {
        const existing = files.get(path);
        if (existing) {
          doc.transact(() => {
            existing.delete(0, existing.length);
            existing.insert(0, content);
          });
          return true;
        }
        const problem = conflict(path);
        if (problem) {
          toast(problem, 'error');
          return false;
        }
        files.set(path, new Y.Text(content));
        return true;
      },
    });
  }

  function quickOpen(): void {
    openPalette(allPaths(), (path) => {
      select(path, { focus: true });
      setView('editor');
    });
  }

  function showShortcuts(): void {
    const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
    const rows: [string, string][] = [
      [`${mod} + S / ${mod} + Enter`, 'コンパイル'],
      [`${mod} + J`, 'カーソル位置を PDF で表示'],
      ['PDF をダブルクリック', '対応するソースの行へ移動'],
      [`${mod} + ホイール / ピンチ`, 'PDF を拡大・縮小'],
      ['ファイル一覧で ↑ ↓ / F2 / Delete', '移動 / 名前変更 / 削除'],
      [`${mod} + P`, 'ファイルをすばやく開く'],
      [`${mod} + Shift + F`, 'プロジェクト内を検索'],
      [`${mod} + Alt + M`, '選択した部分にコメント'],
      [`${mod} + F`, '検索と置換'],
      [`${mod} + B / ${mod} + I`, '太字 / 斜体'],
      [`${mod} + /`, 'コメントの切り替え'],
      [`${mod} + Space`, '補完候補を表示'],
      ['画像を貼り付け / ドロップ', 'アップロードして \\includegraphics を挿入'],
    ];
    const dialog = h(
      'dialog',
      { class: 'dialog shortcuts' },
      h('h2', null, 'キーボードショートカット'),
      h('table', null, ...rows.map(([keys, what]) => h('tr', null, h('td', null, h('kbd', null, keys)), h('td', null, what)))),
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn primary', onclick: () => dialog.close() }, '閉じる')),
    );
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
    document.body.append(dialog);
    dialog.showModal();
  }

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === 'KeyM' && canEdit) {
      e.preventDefault();
      void addComment();
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchProject();
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      quickOpen();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      // Saving is automatic; outside the editor the shortcut still means "compile".
      if (e.defaultPrevented) return; // the editor already handled it
      e.preventDefault();
      void compile();
    }
  });

  function renderUsers(): void {
    clear(usersEl);
    const states = [...awareness.getStates().entries()].filter(([, s]) => s.user);
    states.sort(([a], [b]) => Number(b === doc.clientID) - Number(a === doc.clientID));
    for (const [clientId, state] of states.slice(0, 8)) {
      const u = state.user as { name: string; color: string };
      const me = clientId === doc.clientID;
      const where = !me && state.file ? ` — ${state.file} を編集中（クリックで移動）` : '';
      usersEl.append(
        h('button', {
          class: 'avatar' + (me ? ' me' : ''),
          style: `background:${u.color}`,
          title: me ? `${u.name} (自分)` : u.name + where,
          'aria-label': u.name,
          tabIndex: me ? -1 : 0,
          onclick: me ? undefined : () => follow({ clientId, name: u.name, color: u.color, file: state.file ?? null, cursor: state.cursor?.head ?? null }),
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
    trackingEl.hidden = settings.get('trackChanges') !== (true as unknown as string);
  }

  // -------------------------------------------------------------- wiring
  // The server closes the connection with its own codes when the project goes away under us.
  let leaving = false;
  provider.on('connection-close', (event: CloseEvent | null) => {
    if (leaving || (event?.code !== 4003 && event?.code !== 4004)) return;
    leaving = true;
    provider.destroy();
    // The project is gone or closed to us: do not leave its contents on this device.
    void local?.clearData();
    root.replaceChildren(
      h(
        'div',
        { class: 'center-message' },
        h('h1', null, event.code === 4004 ? 'このプロジェクトは削除されました' : 'このプロジェクトへのアクセス権がなくなりました'),
        h('a', { class: 'btn primary', href: '/' }, 'ホームへ戻る'),
      ),
    );
  });

  // Edits are saved as they are typed; say so, and say clearly when they are not reaching the server.
  let online = provider.wsconnected;
  let savedTimer = 0;
  const renderConn = (saving = false) => {
    connEl.dataset.state = online ? 'ok' : 'offline';
    connEl.textContent = !online ? 'オフライン — 再接続すると自動で同期されます' : saving ? '保存中…' : '保存済み';
  };
  provider.on('status', ({ status }: { status: string }) => {
    online = status === 'connected';
    renderConn();
  });
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (!tr.local || tr.changed.size === 0 || !online) return;
    renderConn(true);
    clearTimeout(savedTimer);
    savedTimer = window.setTimeout(() => renderConn(), 600);
  });
  renderConn();
  awareness.on('change', () => {
    renderUsers();
    renderPresence();
  });

  let started = false;
  const start = async () => {
    if (started) return;
    started = true;
    loading.remove();
    review.start();
    renderSettings();
    renderUsers();
    const last = store.get<string | null>(`wl:last:${id}`, null);
    select(last && exists(last) ? last : exists(mainFile()) ? mainFile() : (allPaths()[0] ?? null));
    showOutputTab('pdf');
    renderBuild();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- shared by the text and asset maps
    // What we last typed into the open file. A rename or a same-name create by someone else swaps
    // the underlying text for a copy that may have been taken a moment before our last keystrokes.
    let typed: { text: Y.Text; content: string; at: number } | null = null;
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      const open = editor.openText;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (tr.local && open && tr.changed.has(open as unknown as Y.AbstractType<Y.YEvent<any>>)) typed = { text: open, content: open.toString(), at: Date.now() };
    });
    const carryOver = (target: Y.Text | undefined, how: 'replace' | 'append') => {
      const mine = typed;
      typed = null;
      if (!canEdit || !target || !mine || mine.text !== editor.openText || Date.now() - mine.at > 3000) return;
      const theirs = target.toString();
      if (theirs === mine.content) return;
      if (how === 'append') {
        if (mine.content && !theirs.includes(mine.content)) target.insert(theirs.length, (theirs && !theirs.endsWith('\n') ? '\n' : '') + mine.content);
        return;
      }
      // Replace only the stretch that differs, so the rest of the copy is left alone.
      let start = 0;
      while (start < theirs.length && start < mine.content.length && theirs[start] === mine.content[start]) start++;
      let end = 0;
      while (end < theirs.length - start && end < mine.content.length - start && theirs[theirs.length - 1 - end] === mine.content[mine.content.length - 1 - end]) end++;
      doc.transact(() => {
        target.delete(start, theirs.length - start - end);
        target.insert(start, mine.content.slice(start, mine.content.length - end));
      });
    };
    const onEntries = (event: Y.YMapEvent<any>) => {
      // Read the change now, act once the transaction is over: opening another file or writing
      // to the document from inside an observer would be folded into the change being applied.
      const added = [...event.changes.keys].filter(([, change]) => change.action === 'add').map(([key]) => key);
      const local = event.transaction.local;
      queueMicrotask(() => applyEntries(added, local));
    };
    const applyEntries = (added: string[], local: boolean) => {
      if (selected && !exists(selected)) {
        const gone = selected;
        // Someone else renamed or moved what we have open: follow it. A move shows up as one
        // entry removed and another added in the same change.
        const base = gone.split('/').pop();
        const moved = added.find((key) => key.split('/').pop() === base) ?? (added.length === 1 ? added[0] : null);
        if (!local && moved && exists(moved)) {
          carryOver(files.get(moved), 'replace');
          select(moved);
          toast(`「${gone}」は「${moved}」に移動されました`);
        } else {
          select(exists(mainFile()) ? mainFile() : null);
          if (!local) toast(`開いていた「${gone}」は削除されました`);
        }
      } else if (selected && files.get(selected) && files.get(selected) !== editor.openText) {
        // Two people created the same file at once and theirs won: keep what we had typed too.
        if (!local) carryOver(files.get(selected), 'append');
        select(selected);
      }
      else renderTree();
    };
    files.observe(onEntries);
    assets.observe(onEntries);
    let sharingVersion = settings.get('sharingVersion');
    settings.observe(() => {
      renderSettings();
      renderTree();
      // The owner changed who may do what: pick up a new role (or the loss of one) right away.
      if (settings.get('sharingVersion') !== sharingVersion) {
        sharingVersion = settings.get('sharingVersion');
        void fetch(`${api}/info`).then(async (res) => {
          const next = res.ok ? ((await res.json()) as { role: Role }).role : null;
          if (next !== role && !leaving) location.reload();
        });
      }
    });
    build.observe(() => {
      renderBuild();
      void loadOutput();
      if (!isCompiling() && dirty && autoCompile) void compile();
    });
    doc.on('afterTransaction', (tr: Y.Transaction) => {
      if (!tr.local || !autoCompile || !canEdit || tr.changed.size === 0) return;
      clearTimeout(autoTimer);
      autoTimer = window.setTimeout(() => void compile(), 2000);
    });

    // First visit to a project that has never been built: show something right away.
    const b = buildState();
    const handoff = canEdit && allPaths().length === 0 ? await takeHandoff(id) : null;
    if (handoff) {
      await importZip(new File([handoff.zip], 'import.zip'));
      if (handoff.engine) settings.set('engine', handoff.engine);
      if (handoff.mainFile && exists(handoff.mainFile)) settings.set('mainFile', handoff.mainFile);
      select(exists(mainFile()) ? mainFile() : (allPaths()[0] ?? null));
      if (allPaths().length > 0) void compile();
    } else if ((b.version ?? 0) === 0 && !isCompiling() && canEdit && allPaths().length > 0) void compile();
    else void loadOutput();
  };
  if (provider.synced) void start();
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
