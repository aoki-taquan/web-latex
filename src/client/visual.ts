import type { Range } from '@codemirror/state';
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
    const el = document.createElement('span');
    el.className = 'cm-v-math';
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

/** Shows headings, emphasis, lists and inline maths formatted, while the text stays LaTeX source. */
export const visualMode = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
      if (!katex) void loadMath().then(() => view.dispatch({}));
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.transactions.length > 0) this.decorations = build(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export const visualTheme = EditorView.baseTheme({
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
