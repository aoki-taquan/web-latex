import { clear, h } from './dom';

/** Subsequence match with a preference for hits at the start of path segments. */
function score(query: string, path: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const p = path.toLowerCase();
  const at = p.indexOf(q);
  if (at >= 0) return 1000 - at - (p.length - q.length) * 0.01 + (at === 0 || p[at - 1] === '/' ? 200 : 0);
  let i = 0;
  let gaps = 0;
  for (let j = 0; j < p.length && i < q.length; j++) {
    if (p[j] === q[i]) i++;
    else if (i > 0) gaps++;
  }
  return i === q.length ? 100 - gaps : 0;
}

/** Ctrl/Cmd+P: type a few letters of a file name and press Enter. */
export function openPalette(paths: string[], onPick: (path: string) => void): void {
  if (document.querySelector('.palette')) return;
  const input = h('input', { type: 'text', placeholder: 'ファイル名で検索…', 'aria-label': 'ファイルを開く', autocomplete: 'off', spellcheck: false });
  const list = h('ul', { class: 'palette-list', role: 'listbox' });
  const dialog = h('dialog', { class: 'dialog palette' }, input, list);
  let matches: string[] = [];
  let active = 0;

  const render = () => {
    matches = paths
      .map((path) => ({ path, s: score(input.value.trim(), path) }))
      .filter((m) => m.s > 0)
      .sort((a, b) => b.s - a.s || a.path.localeCompare(b.path))
      .slice(0, 50)
      .map((m) => m.path);
    active = Math.min(active, Math.max(0, matches.length - 1));
    clear(list);
    matches.forEach((path, i) => {
      const slash = path.lastIndexOf('/');
      const item = h(
        'li',
        { class: 'palette-item' + (i === active ? ' active' : ''), role: 'option', 'aria-selected': String(i === active) },
        h('span', null, path.slice(slash + 1)),
        slash >= 0 ? h('span', { class: 'muted' }, path.slice(0, slash)) : null,
      );
      item.addEventListener('click', () => pick(path));
      list.append(item);
    });
    if (matches.length === 0) list.append(h('li', { class: 'palette-item muted' }, '一致するファイルがありません'));
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (path: string) => {
    dialog.close();
    onPick(path);
  };
  input.addEventListener('input', () => {
    active = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % Math.max(1, matches.length);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (matches[active]) pick(matches[active]);
    }
  });
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  render();
  input.focus();
}
