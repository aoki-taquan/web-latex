import { clear, h, promptDialog, toast } from './dom';
import { diffLines } from './diff';

interface Snapshot {
  id: number;
  at: number;
  by: string;
  label: string;
}

export interface HistoryHost {
  api: string;
  /** Current text of every text file. */
  current: () => Map<string, string>;
  /** Put a file back to the given content (creating it when it no longer exists). */
  restore: (path: string, content: string) => boolean;
  /** False for viewers: they can look at old versions but not bring them back. */
  canRestore: boolean;
}

/** Browse saved versions, see what changed since, and bring files back. */
export async function openHistory(host: HistoryHost): Promise<void> {
  const res = await fetch(`${host.api}/history`).catch(() => null);
  if (!res?.ok) return toast('履歴を読み込めませんでした', 'error');
  let { snapshots } = (await res.json()) as { snapshots: Snapshot[] };

  const snapList = h('div', { class: 'history-col history-snaps' });
  const fileList = h('div', { class: 'history-col history-files' });
  const diffEl = h('div', { class: 'history-diff' });
  const dialog = h(
    'dialog',
    { class: 'dialog history' },
    h(
      'div',
      { class: 'history-head' },
      h('h2', null, '履歴'),
      host.canRestore ? h('button', { class: 'btn small', onclick: () => void saveNamed(null) }, '現在の状態に名前を付けて保存') : null,
      h('span', { class: 'muted' }, 'コンパイル時と、全員がプロジェクトを閉じたときに自動で保存されます。'),
      h('button', { class: 'btn icon small', 'aria-label': '閉じる', onclick: () => dialog.close() }, '×'),
    ),
    h('div', { class: 'history-body' }, snapList, fileList, diffEl),
  );
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());

  const format = new Intl.DateTimeFormat('ja-JP', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  let saved: Record<string, string> = {};

  const showDiff = (path: string) => {
    for (const el of fileList.querySelectorAll('.history-item')) el.classList.toggle('active', (el as HTMLElement).dataset.path === path);
    clear(diffEl);
    const now = host.current().get(path);
    const then = saved[path];
    const lines = diffLines(then ?? '', now ?? '');
    const body = h('pre', { class: 'diff' });
    // Show changes with three lines of context; collapse long unchanged stretches.
    const keep = new Uint8Array(lines.length);
    lines.forEach((line, i) => {
      if (line.kind === 'same') return;
      for (let k = Math.max(0, i - 3); k <= Math.min(lines.length - 1, i + 3); k++) keep[k] = 1;
    });
    let skipped = 0;
    const flush = () => {
      if (skipped > 0) body.append(h('div', { class: 'diff-skip' }, `… 変更のない ${skipped} 行 …`));
      skipped = 0;
    };
    lines.forEach((line, i) => {
      if (!keep[i]) return void skipped++;
      flush();
      body.append(h('div', { class: `diff-line ${line.kind}` }, (line.kind === 'old' ? '− ' : line.kind === 'new' ? '+ ' : '  ') + line.text));
    });
    flush();
    const restoreBtn =
      then !== undefined && host.canRestore
        ? h('button', {
            class: 'btn primary small',
            onclick: () => {
              if (!host.restore(path, then)) return;
              toast(`${path} をこの版に戻しました`);
              renderFiles();
            },
          }, now === undefined ? 'このファイルを復元' : 'このファイルをこの版に戻す')
        : null;
    diffEl.append(
      h(
        'div',
        { class: 'diff-head' },
        h('span', { class: 'path' }, path),
        h('span', { class: 'muted' }, then === undefined ? 'この版より後に作られたファイルです' : now === undefined ? '現在は削除されています' : '− この版の内容　+ 現在の内容'),
        restoreBtn,
      ),
      body,
    );
  };

  const renderFiles = () => {
    clear(fileList);
    clear(diffEl);
    const now = host.current();
    const paths = [...new Set([...Object.keys(saved), ...now.keys()])].sort();
    const changed = paths.filter((p) => saved[p] !== now.get(p));
    if (changed.length === 0) {
      fileList.append(h('p', { class: 'muted pad' }, '現在の内容と同じです。'));
      return;
    }
    for (const path of changed) {
      const tag = saved[path] === undefined ? '新規' : !now.has(path) ? '削除済み' : '変更';
      const item = h('button', { class: 'history-item', dataset: { path } }, h('span', { class: 'history-name' }, path), h('span', { class: 'muted' }, tag));
      item.addEventListener('click', () => showDiff(path));
      fileList.append(item);
    }
    showDiff(changed[0]);
  };

  const selectSnapshot = async (snapshot: Snapshot, el: HTMLElement) => {
    for (const other of snapList.children) other.classList.toggle('active', other === el);
    clear(fileList);
    clear(diffEl);
    fileList.append(h('p', { class: 'muted pad' }, '読み込み中…'));
    const r = await fetch(`${host.api}/history/${snapshot.id}`).catch(() => null);
    if (!r?.ok) return toast('この版を読み込めませんでした', 'error');
    saved = ((await r.json()) as { files: Record<string, string> }).files;
    renderFiles();
  };

  /** Name a version (or, with null, save the current state under a name). Named versions are never pruned. */
  async function saveNamed(snapshot: Snapshot | null): Promise<void> {
    const label = await promptDialog({ title: snapshot ? 'この版に名前を付ける' : '現在の状態を保存', label: '名前（例: 初稿、査読前）', value: snapshot?.label ?? '', okLabel: '保存' });
    if (label === null) return;
    const r = await fetch(`${host.api}/history${snapshot ? `/${snapshot.id}` : ''}`, {
      method: snapshot ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label }),
    }).catch(() => null);
    if (!r?.ok) return toast('保存できませんでした', 'error');
    snapshots = ((await r.json()) as { snapshots: Snapshot[] }).snapshots;
    renderSnapshots(snapshot?.id);
  }

  function renderSnapshots(keep?: number): void {
    clear(snapList);
    if (snapshots.length === 0) {
      snapList.append(h('p', { class: 'muted pad' }, 'まだ履歴がありません。コンパイルすると最初の版が保存されます。'));
    }
    snapshots.forEach((snapshot, i) => {
      const el = h(
        'div',
        { class: 'history-item', role: 'button', tabIndex: 0 },
        h('span', { class: 'history-name' }, snapshot.label ? h('span', { class: 'version-label' }, snapshot.label) : null, format.format(snapshot.at)),
        h('span', { class: 'muted' }, snapshot.by || '自動保存'),
        host.canRestore
          ? h('button', { class: 'link', onclick: (e: Event) => (e.stopPropagation(), void saveNamed(snapshot)) }, snapshot.label ? '名前を変更' : '名前を付ける')
          : null,
      );
      el.addEventListener('click', () => void selectSnapshot(snapshot, el));
      el.addEventListener('keydown', (e) => e.target === el && e.key === 'Enter' && void selectSnapshot(snapshot, el));
      snapList.append(el);
      if (keep === undefined ? i === 0 : snapshot.id === keep) void selectSnapshot(snapshot, el);
    });
  }
  renderSnapshots();

  document.body.append(dialog);
  dialog.showModal();
}
