import { h } from './dom';
import { store } from './storage';

interface Prefs {
  theme: 'system' | 'light' | 'dark';
  fontSize: number;
}

const DEFAULTS: Prefs = { theme: 'system', fontSize: 14 };

export function loadPrefs(): Prefs {
  return { ...DEFAULTS, ...store.get<Partial<Prefs>>('wl:prefs', {}) };
}

/** Per-browser display settings; applied before anything is drawn. */
export function applyPrefs(prefs = loadPrefs()): void {
  const root = document.documentElement;
  if (prefs.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = prefs.theme;
  root.style.setProperty('--editor-font-size', `${prefs.fontSize}px`);
}

export function openPrefs(): void {
  const prefs = loadPrefs();
  const update = () => {
    store.set('wl:prefs', prefs);
    applyPrefs(prefs);
  };
  const theme = h(
    'select',
    { class: 'select' },
    ...(['system', 'light', 'dark'] as const).map((value) =>
      h('option', { value, selected: prefs.theme === value }, { system: 'システムに合わせる', light: 'ライト', dark: 'ダーク' }[value]),
    ),
  );
  const sizeLabel = h('span', { class: 'muted' }, `${prefs.fontSize}px`);
  const size = h('input', { type: 'range', min: '11', max: '22', step: '1', value: String(prefs.fontSize) });
  theme.addEventListener('change', () => {
    prefs.theme = theme.value as Prefs['theme'];
    update();
  });
  size.addEventListener('input', () => {
    prefs.fontSize = Number(size.value);
    sizeLabel.textContent = `${prefs.fontSize}px`;
    update();
  });
  const dialog = h(
    'dialog',
    { class: 'dialog prefs' },
    h('h2', null, '表示設定'),
    h('label', null, 'テーマ', theme, h('span')),
    h('label', null, 'エディタの文字', size, sizeLabel),
    h('p', { class: 'muted' }, 'この設定はこのブラウザにだけ保存されます。'),
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn primary', onclick: () => dialog.close() }, '閉じる')),
  );
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  document.body.append(dialog);
  dialog.showModal();
}
