import { TEMPLATES, TEMPLATE_LABELS } from '../shared/protocol';
import { clear, h, toast } from './dom';
import { forgetProject, recentProjects, type User } from './storage';

export function showHome(root: HTMLElement, navigate: (path: string) => void, user: User): void {
  document.title = 'web-latex';
  const nameInput = h('input', { type: 'text', placeholder: '無題のプロジェクト', maxLength: 200, 'aria-label': 'プロジェクト名' });
  const templateSelect = h(
    'select',
    { class: 'select', 'aria-label': 'テンプレート' },
    ...TEMPLATES.map((t) => h('option', { value: t }, TEMPLATE_LABELS[t])),
  );
  const createBtn = h('button', { class: 'btn primary', type: 'submit' }, '新規プロジェクト');
  const form = h('form', { class: 'create' }, nameInput, templateSelect, createBtn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    createBtn.disabled = true;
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
    }
  });

  const list = h('ul', { class: 'recent' });
  const renderList = () => {
    clear(list);
    const projects = recentProjects();
    if (projects.length === 0) {
      list.append(h('li', { class: 'muted recent-empty' }, 'このブラウザで開いたプロジェクトがここに表示されます。'));
      return;
    }
    for (const p of projects) {
      const link = h('a', { href: `/p/${p.id}`, class: 'recent-link' },
        h('span', { class: 'recent-name' }, p.name || '無題のプロジェクト'),
        h('span', { class: 'muted recent-date' }, new Date(p.openedAt).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })),
      );
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(`/p/${p.id}`);
      });
      list.append(
        h('li', null, link,
          h('button', {
            class: 'btn icon small',
            title: '一覧から外す (プロジェクト自体は削除されません)',
            'aria-label': `${p.name} を一覧から外す`,
            onclick: () => {
              forgetProject(p.id);
              renderList();
            },
          }, '×'),
        ),
      );
    }
  };
  renderList();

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
      h('section', { class: 'card' }, h('h2', null, 'プロジェクトを作成'), form),
      h('section', { class: 'card' }, h('h2', null, '最近開いたプロジェクト'), list),
    ),
  );
  nameInput.focus();
}
