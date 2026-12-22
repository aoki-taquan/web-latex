import { putHandoff } from './handoff';
import { TEMPLATES, TEMPLATE_LABELS } from '../shared/protocol';
import { clear, h, toast, promptDialog, confirmDialog } from './dom';
import type { User } from './storage';

export function showHome(root: HTMLElement, navigate: (path: string) => void, user: User): void {
  document.title = 'web-latex';
  const nameInput = h('input', { type: 'text', placeholder: '無題のプロジェクト', maxLength: 200, 'aria-label': 'プロジェクト名' });
  const templateSelect = h(
    'select',
    { class: 'select', 'aria-label': 'テンプレート' },
    ...TEMPLATES.map((t) => h('option', { value: t }, TEMPLATE_LABELS[t])),
  );
  const createBtn = h('button', { class: 'btn primary', type: 'submit' }, '新規プロジェクト');
  const zipInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  const zipBtn = h('button', { class: 'btn small', type: 'button', title: 'Overleaf などからダウンロードした ZIP をそのまま取り込めます', onclick: () => zipInput.click() }, 'ZIP から作成');
  zipInput.addEventListener('change', async () => {
    const file = zipInput.files?.[0];
    zipInput.value = '';
    if (!file) return;
    zipBtn.disabled = true;
    zipBtn.textContent = '作成中…';
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: nameInput.value.trim() || file.name.replace(/\.zip$/i, ''), template: 'empty' }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const { id } = (await res.json()) as { id: string };
      // Hand the archive to the project screen, which unpacks it once the document is connected.
      await putHandoff(id, { zip: file });
      navigate(`/p/${id}`);
    } catch {
      toast('プロジェクトを作成できませんでした', 'error');
      zipBtn.disabled = false;
      zipBtn.textContent = 'ZIP から作成';
    }
  });
  const githubBtn = h('button', { class: 'btn small', type: 'button', title: '公開されている GitHub リポジトリの内容を取り込みます' }, 'GitHub から作成');
  githubBtn.onclick = async () => {
    const repo = await promptDialog({ title: 'GitHub から作成', label: '公開リポジトリの URL、または owner/name', okLabel: '取り込む' });
    if (!repo?.trim()) return;
    githubBtn.disabled = true;
    githubBtn.textContent = '取得中…';
    try {
      const zip = await fetch('/api/import/github', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo }) });
      if (!zip.ok) throw new Error(((await zip.json().catch(() => null)) as { error?: string } | null)?.error ?? '取得できませんでした');
      const name = nameInput.value.trim() || decodeURIComponent(zip.headers.get('x-wl-name') ?? '') || 'GitHub から';
      const blob = await zip.blob().catch(() => {
        throw new Error('リポジトリが大きすぎるか、取得が中断されました（50 MB まで）');
      });
      const res = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, template: 'empty' }) });
      if (!res.ok) throw new Error('プロジェクトを作成できませんでした');
      const { id } = (await res.json()) as { id: string };
      await putHandoff(id, { zip: blob });
      navigate(`/p/${id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : '取得できませんでした', 'error');
      githubBtn.disabled = false;
      githubBtn.textContent = 'GitHub から作成';
    }
  };
  const form = h('form', { class: 'create' }, nameInput, templateSelect, createBtn, zipInput);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    createBtn.disabled = true;
    createBtn.textContent = '作成中…';
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: nameInput.value, template: templateSelect.value }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const { id } = (await res.json()) as { id: string };
      navigate(`/p/${id}`);
    } catch {
      toast('プロジェクトを作成できませんでした', 'error');
      createBtn.disabled = false;
      createBtn.textContent = '新規プロジェクト';
    }
  });

  interface Project {
    id: string;
    name: string;
    openedAt: number;
    archived: boolean;
    tags: string[];
    trashedAt: number | null;
  }
  let showTrash = false;
  let showArchived = false;
  let activeTag: string | null = null;
  let projects: Project[] | null = null;
  const filter = h('input', { type: 'text', class: 'filter', placeholder: 'プロジェクトを検索…', 'aria-label': 'プロジェクトを検索', hidden: true });
  const list = h('ul', { class: 'recent' });
  const trashToggle = h('button', { class: 'link', hidden: true, style: 'margin-left:14px', onclick: () => ((showTrash = !showTrash), renderList()) });
  const tagBar = h('div', { class: 'tag-bar', hidden: true, 'aria-label': 'タグで絞り込む' });
  const archiveToggle = h('button', { class: 'link', hidden: true, onclick: () => ((showArchived = !showArchived), renderList()) });
  const relative = new Intl.RelativeTimeFormat('ja', { numeric: 'auto' });
  const ago = (time: number): string => {
    const minutes = Math.round((time - Date.now()) / 60000);
    if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
    if (Math.abs(minutes) < 60 * 24) return relative.format(Math.round(minutes / 60), 'hour');
    if (Math.abs(minutes) < 60 * 24 * 30) return relative.format(Math.round(minutes / 60 / 24), 'day');
    return new Date(time).toLocaleDateString('ja-JP', { dateStyle: 'medium' });
  };
  const renderList = () => {
    clear(list);
    if (projects === null) {
      list.append(...[0, 1, 2].map(() => h('li', { class: 'skeleton', 'aria-hidden': 'true' })));
      return;
    }
    filter.hidden = projects.length < 6;
    const query = filter.value.trim().toLowerCase();
    const trashCount = projects.filter((p) => p.trashedAt).length;
    if (trashCount === 0) showTrash = false;
    trashToggle.hidden = trashCount === 0 || showArchived;
    trashToggle.textContent = showTrash ? '← プロジェクト一覧に戻る' : `ゴミ箱 (${trashCount})`;
    if (showTrash) {
      archiveToggle.hidden = true;
      tagBar.hidden = true;
      for (const p of projects.filter((x) => x.trashedAt)) {
        const days = Math.max(0, 30 - Math.floor((Date.now() - p.trashedAt!) / 86_400_000));
        list.append(
          h('li', { class: 'trashed' },
            h('span', { class: 'recent-link' }, h('span', { class: 'recent-name' }, p.name || '無題のプロジェクト'), h('span', { class: 'muted recent-date' }, `あと ${days} 日で完全に削除`)),
            h('button', { class: 'btn small', onclick: async () => {
              const r = await fetch(`/api/projects/${p.id}/restore`, { method: 'POST' }).catch(() => null);
              if (!r?.ok) return toast('復元できませんでした', 'error');
              p.trashedAt = null;
              toast(`「${p.name}」を復元しました`);
              renderList();
            } }, '復元'),
            h('button', { class: 'btn small danger', onclick: async () => {
              if (!(await confirmDialog('完全に削除', `「${p.name}」を完全に削除します。元に戻せません。`, '完全に削除', true))) return;
              const r = await fetch(`/api/projects/${p.id}?permanent=1`, { method: 'DELETE' }).catch(() => null);
              if (!r?.ok) return toast('削除できませんでした', 'error');
              projects = projects!.filter((x) => x.id !== p.id);
              renderList();
            } }, '完全に削除'),
          ),
        );
      }
      return;
    }
    const archivedCount = projects.filter((p) => p.archived && !p.trashedAt).length;
    if (archivedCount === 0) showArchived = false;
    archiveToggle.hidden = archivedCount === 0;
    archiveToggle.textContent = showArchived ? '← プロジェクト一覧に戻る' : `アーカイブ (${archivedCount})`;
    const allTags = [...new Set(projects.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b, 'ja'));
    if (activeTag && !allTags.includes(activeTag)) activeTag = null;
    tagBar.hidden = allTags.length === 0;
    tagBar.replaceChildren(
      ...allTags.map((tag) =>
        h('button', { class: 'tag' + (tag === activeTag ? ' active' : ''), 'aria-pressed': String(tag === activeTag), onclick: () => ((activeTag = tag === activeTag ? null : tag), renderList()) }, tag),
      ),
    );
    const shown = projects.filter((p) => !p.trashedAt && p.archived === showArchived && (!activeTag || p.tags.includes(activeTag)) && p.name.toLowerCase().includes(query));
    if (shown.length === 0) {
      list.append(
        h('li', { class: 'muted recent-empty' }, projects.filter((p) => !p.archived && !p.trashedAt).length === 0 && !showArchived && !query ? 'まだプロジェクトがありません。上のフォームから作成するか、共有された URL を開いてください。' : '一致するプロジェクトがありません。'),
      );
      return;
    }
    for (const p of shown) {
      const link = h('a', { href: `/p/${p.id}`, class: 'recent-link' },
        h('span', { class: 'recent-name' }, p.name || '無題のプロジェクト', ...p.tags.map((tag) => h('span', { class: 'tag small' }, tag))),
        h('span', { class: 'muted recent-date', title: new Date(p.openedAt).toLocaleString('ja-JP') }, ago(p.openedAt)),
      );
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(`/p/${p.id}`);
      });
      list.append(
        h('li', null, link,
          h('button', {
            class: 'btn small',
            'aria-label': `${p.name} のタグを編集`,
            onclick: async () => {
              const input = await promptDialog({ title: 'タグ', label: 'カンマ区切りで入力（自分にだけ見えます）', value: p.tags.join(', '), okLabel: '保存' });
              if (input === null) return;
              p.tags = [...new Set(input.split(/[,、]/).map((t) => t.trim().slice(0, 30)).filter(Boolean))].slice(0, 10);
              renderList();
              void fetch(`/api/me/projects/${p.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tags: p.tags }) });
            },
          }, 'タグ'),
          h('button', {
            class: 'btn small',
            'aria-label': `${p.name} を${p.archived ? 'アーカイブから戻す' : 'アーカイブする'}`,
            onclick: () => {
              p.archived = !p.archived;
              renderList();
              void fetch(`/api/me/projects/${p.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: p.archived }) });
            },
          }, p.archived ? '戻す' : 'アーカイブ'),
          h('button', {
            class: 'btn icon small',
            title: '一覧から外す (プロジェクト自体は削除されません)',
            'aria-label': `${p.name} を一覧から外す`,
            onclick: () => {
              projects = projects!.filter((x) => x.id !== p.id);
              renderList();
              void fetch(`/api/me/projects/${p.id}`, { method: 'DELETE' });
            },
          }, '×'),
        ),
      );
    }
  };
  filter.addEventListener('input', renderList);
  renderList();
  fetch('/api/me/projects')
    .then(async (res) => {
      if (!res.ok) throw new Error(String(res.status));
      projects = ((await res.json()) as { projects: Project[] }).projects;
    })
    .catch(() => {
      projects = [];
      toast('プロジェクト一覧を読み込めませんでした', 'error');
    })
    .finally(renderList);

  root.replaceChildren(
    h('main', { class: 'home' },
      h('header', { class: 'home-head' },
        h('span', { class: 'logo big' }, 'T'),
        h('div', null,
          h('h1', null, 'web-latex'),
          h('p', { class: 'muted' }, 'ブラウザで動く LaTeX 共同編集環境。URL を共有するだけで一緒に書けます。'),
        ),
        h('div', { class: 'whoami', title: user.email }, h('span', { class: 'muted' }, 'ログイン中'), h('strong', null, user.name)),
      ),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'プロジェクトを作成'), h('span', { class: 'create-more' }, zipBtn, githubBtn)), form),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'プロジェクト'), filter), tagBar, list, archiveToggle, trashToggle),
    ),
  );
  nameInput.focus();
}
