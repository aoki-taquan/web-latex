import { h, showMenu } from './dom';

export interface InsertHost {
  insert(text: string): void;
  /** Uploaded images, as project paths. */
  images(): string[];
  /** \label names and bibliography keys found in the project. */
  labels(): string[];
  citations(): string[];
}

function pick(title: string, label: string, options: string[], empty: string): Promise<string | null> {
  return new Promise((resolve) => {
    const select = h('select', { class: 'input', 'aria-label': label }, ...options.map((o) => h('option', { value: o }, o)));
    const form = h(
      'form',
      { method: 'dialog' },
      h('h2', null, title),
      options.length > 0 ? h('label', { class: 'field' }, h('span', null, label), select) : h('p', { class: 'muted' }, empty),
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', value: 'cancel' }, 'キャンセル'), options.length > 0 ? h('button', { class: 'btn primary', value: 'ok' }, '挿入') : null),
    );
    const dialog = h('dialog', { class: 'dialog' }, form);
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'ok' ? select.value : null);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Choose a table size on a grid, the way word processors do. */
function pickTable(): Promise<[number, number] | null> {
  return new Promise((resolve) => {
    let size: [number, number] | null = null;
    const label = h('p', { class: 'muted', 'aria-live': 'polite' }, '大きさを選んでください');
    const grid = h('div', { class: 'table-grid', role: 'grid', 'aria-label': '表の大きさ' });
    const paint = (rows: number, cols: number) => {
      label.textContent = `${rows} 行 × ${cols} 列`;
      for (const cell of grid.children) {
        const el = cell as HTMLElement;
        el.classList.toggle('on', Number(el.dataset.r) <= rows && Number(el.dataset.c) <= cols);
      }
    };
    const dialog = h('dialog', { class: 'dialog' }, h('h2', null, '表を挿入'), grid, label, h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => dialog.close() }, 'キャンセル')));
    for (let r = 1; r <= 8; r++) {
      for (let c = 1; c <= 8; c++) {
        const cell = h('button', { class: 'table-cell', 'data-r': String(r), 'data-c': String(c), 'aria-label': `${r} 行 × ${c} 列` });
        cell.onmouseenter = cell.onfocus = () => paint(r, c);
        cell.onclick = () => {
          size = [r, c];
          dialog.close();
        };
        grid.append(cell);
      }
    }
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(size);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function openInsertMenu(anchor: HTMLElement, host: InsertHost): void {
  showMenu(anchor, [
    {
      label: '表…',
      action: async () => {
        const size = await pickTable();
        if (!size) return;
        const [rows, cols] = size;
        const row = (name: (c: number) => string) => Array.from({ length: cols }, (_, c) => name(c)).join(' & ') + ' \\\\\n';
        host.insert(
          `\\begin{table}[htbp]\n\\centering\n\\caption{表の説明}\n\\label{tab:label}\n\\begin{tabular}{${'l'.repeat(cols)}}\n\\hline\n${row((c) => `見出し${c + 1}`)}\\hline\n${row(() => ' ').repeat(rows - 1)}\\hline\n\\end{tabular}\n\\end{table}\n`,
        );
      },
    },
    {
      label: '図…',
      action: async () => {
        const image = await pick('図を挿入', '画像', host.images(), '画像がまだありません。ファイル一覧にドラッグしてアップロードしてください。');
        if (image) host.insert(`\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.8\\linewidth]{${image}}\n\\caption{図の説明}\n\\label{fig:${image.replace(/^.*\//, '').replace(/\.[^.]+$/, '')}}\n\\end{figure}\n`);
      },
    },
    { label: '箇条書き', action: () => host.insert('\\begin{itemize}\n\\item \n\\item \n\\end{itemize}\n') },
    { label: '番号付きリスト', action: () => host.insert('\\begin{enumerate}\n\\item \n\\item \n\\end{enumerate}\n') },
    { label: '数式', action: () => host.insert('\\begin{equation}\n  \n\\end{equation}\n') },
    {
      label: '相互参照…',
      action: async () => {
        const label = await pick('相互参照を挿入', 'ラベル', host.labels(), '\\label{…} がまだありません。');
        if (label) host.insert(`\\ref{${label}}`);
      },
    },
    {
      label: '文献の引用…',
      action: async () => {
        const key = await pick('引用を挿入', '文献', host.citations(), '.bib ファイルに文献がまだありません。');
        if (key) host.insert(`\\cite{${key}}`);
      },
    },
    { label: 'リンク', action: () => host.insert('\\href{https://}{表示する文字}') },
  ]);
}
