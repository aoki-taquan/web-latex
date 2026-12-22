import { StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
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

/** A read-only picture of a tabular environment; clicking it brings the source back for editing. */
class TableWidget extends WidgetType {
  constructor(private body: string) {
    super();
  }
  override eq(other: TableWidget): boolean {
    return other.body === this.body;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-v-table';
    wrap.title = 'クリックで LaTeX のソースを編集';
    const table = document.createElement('table');
    const rows = this.body
      .replace(/(^|[^\\])%.*$/gm, '$1')
      .replace(/\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\}|cmidrule(\([^)]*\))?\{[^}]*\})/g, '')
      .split(/\\\\(?:\[[^\]]*\])?/)
      .map((row) => row.trim())
      .filter(Boolean);
    rows.forEach((row, index) => {
      const tr = table.insertRow();
      for (const cell of row.split(/(?<!\\)&/)) {
        const td = document.createElement(index === 0 ? 'th' : 'td');
        const multi = /\\multicolumn\{(\d+)\}\{[^}]*\}\{([\s\S]*)\}/.exec(cell);
        if (multi) td.colSpan = Number(multi[1]);
        td.textContent = (multi ? multi[2] : cell).replace(/\\(textbf|textit|emph|texttt|mathrm)\{([^}]*)\}/g, '$2').replace(/\\([&%$#_])/g, '$1').trim();
        tr.append(td);
      }
    });
    wrap.append(table);
    return wrap;
  }
  override ignoreEvent(): boolean {
    return false;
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
  '.cm-v-table': { padding: '6px 0', cursor: 'pointer', fontFamily: 'var(--sans, system-ui, sans-serif)' },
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
