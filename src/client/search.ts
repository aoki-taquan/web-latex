import { clear, h } from './dom';
import { searchFiles, type SearchHit } from './textsearch';

/** Ctrl/Cmd+Shift+F: find text anywhere in the project and jump to it. */
export function openSearch(files: () => Iterable<[string, string]>, onPick: (hit: SearchHit) => void): void {
  if (document.querySelector('.palette')) return;
  const input = h('input', { type: 'text', placeholder: 'プロジェクト全体から検索…', 'aria-label': 'プロジェクト内を検索', autocomplete: 'off', spellcheck: false });
  const summary = h('p', { class: 'muted', style: 'margin:8px 4px 0;font-size:12px' }, '2 文字以上入力してください');
  const list = h('ul', { class: 'palette-list', role: 'listbox' });
  const dialog = h('dialog', { class: 'dialog palette' }, input, summary, list);
  let hits: SearchHit[] = [];
  let active = 0;

  const render = () => {
    clear(list);
    hits.forEach((hit, i) => {
      // Keep the match in view even on long lines.
      const start = Math.max(0, hit.column - 30);
      const item = h(
        'li',
        { class: 'search-result' + (i === active ? ' active' : ''), role: 'option', 'aria-selected': String(i === active) },
        h('span', { class: 'where' }, `${hit.path}:${hit.line}`),
        h(
          'span',
          { class: 'snippet' },
          (start > 0 ? '…' : '') + hit.text.slice(start, hit.column),
          h('mark', null, hit.text.slice(hit.column, hit.column + hit.length)),
          hit.text.slice(hit.column + hit.length, hit.column + hit.length + 120),
        ),
      );
      item.addEventListener('click', () => pick(hit));
      list.append(item);
    });
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (hit: SearchHit) => {
    dialog.close();
    onPick(hit);
  };
  input.addEventListener('input', () => {
    const query = input.value;
    hits = searchFiles(files(), query);
    active = 0;
    summary.textContent = query.length < 2 ? '2 文字以上入力してください' : hits.length === 0 ? '見つかりませんでした' : `${hits.length}${hits.length >= 300 ? '+' : ''} 件`;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (hits[active]) pick(hits[active]);
    }
  });
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}
