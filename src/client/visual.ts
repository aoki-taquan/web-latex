import { StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
import { parseTable, specEdit, tableEdit } from './table';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';

// Maths rendering is sizeable and only wanted in the visual mode: loaded on first use.
let katex: { renderToString: (tex: string, options: object) => string } | null = null;
let loading: Promise<void> | null = null;
export function loadMath(): Promise<void> {
  loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([mod]) => {
    katex = mod.default;
  });
  return loading;
}

class MathWidget extends WidgetType {
  constructor(private tex: string, private display: boolean) {
    super();
  }
  override eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.display === this.display;
  }
  toDOM(): HTMLElement {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'cm-v-math cm-v-display' : 'cm-v-math';
    el.title = this.tex;
    try {
      el.innerHTML = katex!.renderToString(this.tex, { throwOnError: false, displayMode: this.display, output: 'html' });
    } catch {
      el.textContent = this.tex;
    }
    return el;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** Turns a path from \\includegraphics into something an <img> can load; set by the project screen. */
let resolveImage: (path: string) => string | null = () => null;
export function setImageResolver(fn: (path: string) => string | null): void {
  resolveImage = fn;
}

class FigureWidget extends WidgetType {
  constructor(private url: string, private name: string) {
    super();
  }
  override eq(other: FigureWidget): boolean {
    return other.url === this.url;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-v-figure';
    const img = document.createElement('img');
    img.src = this.url;
    img.alt = this.name;
    img.loading = 'lazy';
    wrap.append(img);
    return wrap;
  }
}

const BLOCK_MATH = /\\begin\{(equation|align|gather|multline|eqnarray)(\*?)\}([\s\S]*?)\\end\{\1\2\}|\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g;
const FIGURE = /\\includegraphics(?:\[[^\]]*\])?\{([^}\n]+)\}/g;
const TABLE = /\\begin\{tabular\}(?:\[[^\]]*\])?\{[^\n]*?\}\s*\n([\s\S]*?)\\end\{tabular\}/g;
const mathReady = StateEffect.define<null>();

/** A tabular environment shown as a table. Plain cells are edited in place; the rest via the source. */
class TableWidget extends WidgetType {
  constructor(private body: string) {
    super();
  }
  override eq(other: TableWidget): boolean {
    return other.body === this.body;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-v-table';
    const table = document.createElement('table');
    // The table element outlives edits to its cells (see updateDOM), so it carries the current source.
    const live = wrap as unknown as HTMLElement & { wlBody: string };
    live.wlBody = this.body;
    const editable = view.state.facet(EditorView.editable);
    // Where this table's body starts in the document, found afresh at the time of each edit.
    const bodyStart = (): number | null => {
      const text = view.state.doc.toString();
      const at = text.indexOf(live.wlBody, Math.max(0, view.posAtDOM(wrap) - 1));
      return at < 0 ? null : at;
    };
    const showSource = () => {
      const at = bodyStart();
      if (at !== null) view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
      view.focus();
    };
    parseTable(this.body).forEach((row, r) => {
      const tr = table.insertRow();
      row.forEach((first, c) => {
        // Offsets and text as they are now, not as they were when the table was drawn.
        const now = () => parseTable(live.wlBody)[r]?.[c] ?? first;
        const cell = first;
        const td = document.createElement(r === 0 ? 'th' : 'td');
        td.colSpan = cell.span;
        td.textContent = cell.text;
        if (cell.plain && editable) {
          td.className = 'cm-v-cell';
          td.tabIndex = 0;
          // A real text field does the editing: the editor around it then leaves the keys alone.
          const edit = () => {
            if (td.querySelector('input')) return;
            const input = document.createElement('input');
            const before = now().text;
            input.value = before;
            input.size = Math.max(4, before.length + 2);
            input.setAttribute('aria-label', 'セルの内容');
            let cancelled = false;
            input.addEventListener('blur', () => {
              const target = now();
              const value = cancelled ? target.text : input.value.replace(/\s+/g, ' ').trim();
              td.textContent = value;
              if (value === target.text) return;
              const at = bodyStart();
              if (at === null) return;
              const insert = value.replace(/([&%$#_])/g, '\\$1') || ' ';
              view.dispatch({ changes: { from: at + target.from, to: at + target.to, insert }, userEvent: 'input.type' });
            });
            input.addEventListener('keydown', (e) => {
              e.stopPropagation();
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                cancelled = e.key === 'Escape';
                input.blur();
              }
            });
            td.replaceChildren(input);
            input.focus();
            input.select();
          };
          td.addEventListener('mousedown', (e) => {
            if (e.target === td) e.preventDefault();
            edit();
          });
          td.addEventListener('keydown', (e) => e.key === 'Enter' && e.target === td && (e.preventDefault(), edit()));
        } else {
          td.title = 'クリックで LaTeX のソースを編集';
          td.addEventListener('mousedown', (e) => {
            e.preventDefault();
            showSource();
          });
        }
        tr.append(td);
      });
    });
    const source = document.createElement('button');
    source.type = 'button';
    source.className = 'cm-v-table-source';
    source.textContent = 'ソースを編集';
    source.addEventListener('mousedown', (e) => {
      e.preventDefault();
      showSource();
    });
    const tools = document.createElement('div');
    tools.className = 'cm-v-table-tools';
    if (editable) {
      const change = (action: Parameters<typeof tableEdit>[1]) => {
        const at = bodyStart();
        const edits = tableEdit(live.wlBody, action);
        if (at === null || !edits) return;
        const changes = edits.map((e) => ({ from: at + e.from, to: at + e.to, insert: e.insert }));
        if (action === 'addColumn' || action === 'removeColumn') {
          // The column specification sits at the end of the \\begin{tabular}{…} line above the body.
          const head = view.state.doc.lineAt(at - 1);
          const m = /\{([^{}]*)\}\s*$/.exec(head.text);
          const spec = m && specEdit(m[1], action);
          if (m && spec) changes.unshift({ from: head.from + m.index + 1, to: head.from + m.index + 1 + m[1].length, insert: spec });
        }
        view.dispatch({ changes, userEvent: 'input' });
      };
      for (const [label, name, action] of [['＋ 行', '行を追加', 'addRow'], ['＋ 列', '列を追加', 'addColumn'], ['− 行', '最後の行を削除', 'removeRow'], ['− 列', '最後の列を削除', 'removeColumn']] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cm-v-table-source';
        button.textContent = label;
        button.title = name;
        button.setAttribute('aria-label', name);
        button.addEventListener('mousedown', (e) => e.preventDefault());
        button.addEventListener('click', () => change(action));
        tools.append(button);
      }
    }
    tools.append(source);
    wrap.append(table, tools);
    return wrap;
  }
  /** Keep the same table element when only cell text changed, so a cell being edited is not lost. */
  override updateDOM(dom: HTMLElement): boolean {
    const live = dom as HTMLElement & { wlBody: string };
    const before = parseTable(live.wlBody);
    const after = parseTable(this.body);
    const same = before.length === after.length && before.every((row, r) => row.length === after[r].length && row.every((cell, c) => cell.plain === after[r][c].plain && cell.span === after[r][c].span));
    if (!same) return false;
    live.wlBody = this.body;
    const rows = dom.querySelectorAll('tr');
    after.forEach((row, r) =>
      row.forEach((cell, c) => {
        const td = rows[r]?.children[c];
        if (td && !td.querySelector('input') && td.textContent !== cell.text) td.textContent = cell.text;
      }),
    );
    return true;
  }
  // Typing and clicking inside the table belong to its cells, not to the editor around it.
  override ignoreEvent(): boolean {
    return true;
  }
}

/** Display maths and figures span lines or sit between them, which only a state field may decorate. */
function buildBlocks(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  const text = state.doc.toString();
  const { from: selFrom, to: selTo } = state.selection.main;
  if (katex) {
    BLOCK_MATH.lastIndex = 0;
    for (let m = BLOCK_MATH.exec(text); m; m = BLOCK_MATH.exec(text)) {
      const from = m.index;
      const to = from + m[0].length;
      // Only whole lines can be replaced by a block, and not the ones being edited.
      const first = state.doc.lineAt(from);
      const last = state.doc.lineAt(to);
      if (first.from !== from || last.to !== to || (selFrom <= to && selTo >= from)) continue;
      const body = (m[3] ?? m[4] ?? m[5] ?? '').replace(/\\label\{[^}]*\}/g, '').replace(/\\nonumber|\\notag/g, '');
      const tex = m[1] === 'align' || m[1] === 'eqnarray' ? `\\begin{aligned}${body}\\end{aligned}` : m[1] === 'gather' || m[1] === 'multline' ? `\\begin{gathered}${body}\\end{gathered}` : body;
      out.push(Decoration.replace({ widget: new MathWidget(tex.trim(), true), block: true }).range(from, to));
    }
  }
  TABLE.lastIndex = 0;
  for (let m = TABLE.exec(text); m; m = TABLE.exec(text)) {
    const from = m.index;
    const to = from + m[0].length;
    if (state.doc.lineAt(from).from !== from || state.doc.lineAt(to).to !== to || (selFrom <= to && selTo >= from)) continue;
    out.push(Decoration.replace({ widget: new TableWidget(m[1]), block: true }).range(from, to));
  }
  FIGURE.lastIndex = 0;
  for (let m = FIGURE.exec(text); m; m = FIGURE.exec(text)) {
    const url = resolveImage(m[1].trim());
    if (url) out.push(Decoration.widget({ widget: new FigureWidget(url, m[1]), block: true, side: 1 }).range(state.doc.lineAt(m.index).to));
  }
  return Decoration.set(out, true);
}

const blockField = StateField.define<DecorationSet>({
  create: buildBlocks,
  update(value, tr) {
    return tr.docChanged || tr.selection || tr.effects.some((e) => e.is(mathReady)) ? buildBlocks(tr.state) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-v-bullet';
    el.textContent = '•';
    return el;
  }
}

const HEADING = /^(\s*\\(chapter|section|subsection|subsubsection|paragraph)\*?\{)(.*)(\}\s*)$/;
const STYLES: Record<string, string> = { textbf: 'cm-v-bold', textit: 'cm-v-italic', emph: 'cm-v-italic', underline: 'cm-v-underline', texttt: 'cm-v-mono' };
const INLINE = /\\(textbf|textit|emph|underline|texttt)\{([^{}\n]*)\}|(?<!\\)\$([^$\n]+?)(?<!\\)\$|\\\(([^\n]+?)\\\)/g;
const hide = Decoration.replace({});

function build(view: EditorView): DecorationSet {
  const out: Range<Decoration>[] = [];
  const { from: selFrom, to: selTo } = view.state.selection.main;
  // Markup shows itself again wherever the cursor is, so it can be edited as plain source.
  const editing = (from: number, to: number) => selFrom <= to && selTo >= from;
  for (const range of view.visibleRanges) {
    for (let pos = range.from; pos <= range.to; ) {
      const line = view.state.doc.lineAt(pos);
      pos = line.to + 1;
      const text = line.text;
      if (/^\s*%/.test(text)) continue;
      const active = editing(line.from, line.to);

      const heading = HEADING.exec(text);
      if (heading) {
        out.push(Decoration.line({ class: `cm-v-heading cm-v-${heading[2]}` }).range(line.from));
        if (!active) {
          out.push(hide.range(line.from, line.from + heading[1].length));
          out.push(hide.range(line.to - heading[4].length, line.to));
        }
      }
      const item = /^(\s*)\\item\b ?/.exec(text);
      if (item && !editing(line.from, line.from + item[0].length)) {
        out.push(Decoration.replace({ widget: new BulletWidget() }).range(line.from + item[1].length, line.from + item[0].length));
      }
      if (/^\s*\\(begin|end)\{(itemize|enumerate|description|center|abstract|quote)\}\s*$/.test(text)) {
        out.push(Decoration.line({ class: 'cm-v-structure' }).range(line.from));
      }

      INLINE.lastIndex = 0;
      for (let m = INLINE.exec(text); m; m = INLINE.exec(text)) {
        const from = line.from + m.index;
        const to = from + m[0].length;
        if (m[1]) {
          const open = m[1].length + 2;
          out.push(Decoration.mark({ class: STYLES[m[1]] }).range(from + open, Math.max(from + open, to - 1)));
          if (!editing(from, to) && m[2].length > 0) {
            out.push(hide.range(from, from + open));
            out.push(hide.range(to - 1, to));
          }
        } else if (katex && !editing(from, to)) {
          out.push(Decoration.replace({ widget: new MathWidget(m[3] ?? m[4], false) }).range(from, to));
        }
      }
    }
  }
  return Decoration.set(out, true);
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
      if (!katex) void loadMath().then(() => view.dispatch({ effects: mathReady.of(null) }));
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.transactions.length > 0) this.decorations = build(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Shows headings, emphasis, lists, maths and figures formatted, while the text stays LaTeX source. */
export const visualMode = [inlinePlugin, blockField];

export const visualTheme = EditorView.baseTheme({
  '.cm-v-math.cm-v-display': { display: 'block', textAlign: 'center', padding: '8px 0', cursor: 'pointer' },
  '.cm-v-table': { padding: '6px 0', textAlign: 'center', fontFamily: 'var(--sans, system-ui, sans-serif)' },
  '.cm-v-cell': { cursor: 'text', minWidth: '2.5em' },
  '.cm-v-cell:focus': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
  '.cm-v-cell input': { font: 'inherit', color: 'inherit', background: 'var(--surface)', border: '1px solid var(--accent)', borderRadius: '3px', padding: '0 3px', margin: '-1px -4px', maxWidth: '18em' },
  '.cm-v-table-tools': { display: 'flex', justifyContent: 'center', gap: '10px', marginTop: '4px' },
  '.cm-v-table-source': { border: '0', background: 'none', color: 'var(--muted)', fontSize: '11px', cursor: 'pointer', textDecoration: 'underline' },
  '.cm-v-table table': { borderCollapse: 'collapse', margin: '0 auto' },
  '.cm-v-table th, .cm-v-table td': { border: '1px solid var(--border)', padding: '3px 10px', textAlign: 'left' },
  '.cm-v-table th': { background: 'var(--bg)' },
  '.cm-v-figure': { textAlign: 'center', padding: '6px 0' },
  '.cm-v-figure img': { maxWidth: '70%', maxHeight: '260px', border: '1px solid var(--border)', borderRadius: '4px', background: '#fff' },
  '.cm-v-heading': { fontFamily: 'var(--sans, system-ui, sans-serif)', fontWeight: '700', lineHeight: '1.5' },
  '.cm-v-chapter': { fontSize: '1.7em' },
  '.cm-v-section': { fontSize: '1.45em' },
  '.cm-v-subsection': { fontSize: '1.2em' },
  '.cm-v-subsubsection, .cm-v-paragraph': { fontSize: '1.05em' },
  '.cm-v-bold': { fontWeight: '700' },
  '.cm-v-italic': { fontStyle: 'italic' },
  '.cm-v-underline': { textDecoration: 'underline' },
  '.cm-v-mono': { fontFamily: 'var(--mono)' },
  '.cm-v-bullet': { display: 'inline-block', width: '1.4em', textAlign: 'center', color: 'var(--muted)' },
  '.cm-v-structure': { opacity: '0.45', fontSize: '0.85em' },
  '.cm-v-math': { padding: '0 2px', cursor: 'text' },
});
