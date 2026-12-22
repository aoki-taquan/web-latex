import { h, toast } from './dom';
import { showHome } from './home';

const root = document.getElementById('app')!;

function navigate(path: string): void {
  history.pushState(null, '', path);
  void route();
}

async function ensureSession(): Promise<boolean> {
  const res = await fetch('/api/session').catch(() => null);
  if (!res?.ok) return true; // let the page itself surface connection problems
  const session = (await res.json()) as { passwordRequired: boolean; authorized: boolean };
  if (!session.passwordRequired || session.authorized) return true;

  const input = h('input', { type: 'password', placeholder: 'パスワード', autocomplete: 'current-password', 'aria-label': 'パスワード' });
  const form = h('form', { class: 'create' }, input, h('button', { class: 'btn primary', type: 'submit' }, 'ログイン'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const login = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: input.value }),
    });
    if (login.ok) void route();
    else toast('パスワードが違います', 'error');
  });
  root.replaceChildren(
    h('main', { class: 'home' }, h('section', { class: 'card' }, h('h2', null, 'このサイトはパスワードで保護されています'), form)),
  );
  input.focus();
  return false;
}

async function route(): Promise<void> {
  if (!(await ensureSession())) return;
  const project = location.pathname.match(/^\/p\/([A-Za-z0-9_-]+)\/?$/);
  if (project) {
    // The editor (CodeMirror, pdf.js, Yjs) is only loaded when a project is opened.
    const { openProject } = await import('./project');
    await openProject(root, project[1]);
  } else {
    showHome(root, navigate);
  }
}

// Leaving a project tears down its connection; a full reload is the simplest correct way.
window.addEventListener('popstate', () => location.reload());
void route();
