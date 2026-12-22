import { h } from './dom';
import { showHome } from './home';
import { applyPrefs } from './prefs';
import type { User } from './storage';

applyPrefs();
const root = document.getElementById('app')!;

function navigate(path: string): void {
  history.pushState(null, '', path);
  void route();
}

/** Sign-in is Cloudflare Access; the worker tells us who it let through. */
async function currentUser(): Promise<User | null> {
  const res = await fetch('/api/session').catch(() => null);
  if (res?.ok) return ((await res.json()) as { user: User }).user;
  const detail = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
  root.replaceChildren(
    h(
      'div',
      { class: 'center-message' },
      h('h1', null, res?.status === 401 ? 'ログインが必要です' : res ? 'サーバーの設定に問題があります' : 'サーバーに接続できません'),
      h('p', { class: 'muted' }, detail ?? 'しばらくしてからもう一度お試しください。'),
      // A full reload sends the browser back through the Access login page.
      h('button', { class: 'btn primary', onclick: () => location.reload() }, '再読み込み'),
    ),
  );
  return null;
}

async function route(): Promise<void> {
  const user = await currentUser();
  if (!user) return;
  const project = location.pathname.match(/^\/p\/([A-Za-z0-9_-]+)\/?$/);
  if (project) {
    // The editor (CodeMirror, pdf.js, Yjs) is only loaded when a project is opened.
    const { openProject } = await import('./project');
    await openProject(root, project[1], user);
  } else {
    showHome(root, navigate, user);
  }
}

// Leaving a project tears down its connection; a full reload is the simplest correct way.
window.addEventListener('popstate', () => location.reload());
void route();
