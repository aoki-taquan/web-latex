import { basicSetup } from 'codemirror';
import { Compartment, EditorSelection, EditorState, Prec, Transaction, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type Command, type DecorationSet } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { indentWithTab } from '@codemirror/commands';
import {
  autocompletion,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { tags as t } from '@lezer/highlight';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import { loadPrefs } from './prefs';
import { visualMode, visualTheme } from './visual';
import { vim } from '@replit/codemirror-vim';
import { emacs } from '@replit/codemirror-emacs';
import type { Awareness } from 'y-protocols/awareness';

const highlight = HighlightStyle.define([
  { tag: [t.tagName, t.keyword], color: 'var(--tok-command)' },
  { tag: [t.atom, t.special(t.variableName), t.variableName], color: 'var(--tok-atom)' },
  { tag: t.comment, color: 'var(--tok-comment)', fontStyle: 'italic' },
  { tag: [t.string, t.number], color: 'var(--tok-string)' },
  { tag: [t.bracket, t.meta], color: 'var(--tok-bracket)' },
  { tag: t.standard(t.variableName), color: 'var(--tok-builtin)' },
  { tag: t.invalid, color: 'var(--danger)' },
]);

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--editor-font-size, 14px)', backgroundColor: 'var(--surface)', color: 'var(--text)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  // Room above the first line for a collaborator's name tag.
  '.cm-content': { caretColor: 'var(--text)', padding: '18px 0 8px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '.cm-gutters': { backgroundColor: 'var(--surface)', color: 'var(--muted)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--line-active)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--line-active)', color: 'var(--text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--selection)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--selection-match)' },
  '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--text)', borderColor: 'var(--border)' },
  '.cm-panels input, .cm-panels button': { fontSize: '13px' },
  '.cm-tooltip': { backgroundColor: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '6px', overflow: 'hidden' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent)', color: '#fff' },
  '.cm-completionDetail': { opacity: '0.7', fontStyle: 'normal', marginLeft: '1em' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--panel)', border: '1px solid var(--border)', color: 'var(--muted)' },
  '.cm-ySelectionInfo': { fontFamily: 'var(--sans)', fontSize: '11px', padding: '1px 4px', borderRadius: '3px 3px 3px 0', opacity: '1', top: '-1.5em' },
  '.cm-diagnostic': { fontFamily: 'var(--sans)', fontSize: '13px', padding: '6px 10px' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--danger)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--warning)' },
  '.cm-comment': { backgroundColor: 'var(--comment)', borderBottom: '2px solid var(--comment-line)', cursor: 'pointer' },
  '.cm-tc-insert': { backgroundColor: 'var(--tc-insert)', borderBottom: '2px solid var(--tc-insert-line)' },
  '.cm-tc-delete': { backgroundColor: 'var(--tc-delete)', borderBottom: 'none', color: 'var(--danger)', textDecoration: 'line-through', padding: '0 2px', borderRadius: '2px', whiteSpace: 'pre-wrap' },
  '.cm-flash-line': { backgroundColor: 'var(--flash) !important' },
  '&.cm-focused': { outline: 'none' },
});

/** Text that carries an open comment. */
export interface Mark {
  id: string;
  from: number;
  to: number;
  /** A comment, or a tracked insertion or deletion waiting for review. */
  kind: 'comment' | 'insert' | 'delete';
  /** For deletions: the text that was removed. */
  text?: string;
}

/** One edit the local user just made, in positions of the document after the edit. */
export interface UserEdit {
  from: number;
  to: number;
  deleted: string;
  forward: boolean;
}

class DeletedWidget extends WidgetType {
  constructor(private id: string, private text: string) {
    super();
  }
  override eq(other: DeletedWidget): boolean {
    return other.id === this.id && other.text === this.text;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-tc-delete cm-comment';
    el.setAttribute('data-thread', this.id);
    el.title = '削除の提案';
    el.textContent = this.text.length > 80 ? this.text.slice(0, 80) + '…' : this.text;
    return el;
  }
}
const setMarks = StateEffect.define<Mark[]>();
const markField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setMarks)) continue;
      const length = tr.state.doc.length;
      value = Decoration.set(
        effect.value
          .filter((m) => m.to <= length && (m.kind === 'delete' ? true : m.from < m.to))
          .map((m) =>
            m.kind === 'delete'
              ? Decoration.widget({ widget: new DeletedWidget(m.id, m.text ?? ''), side: 1 }).range(m.from)
              : Decoration.mark({ class: m.kind === 'insert' ? 'cm-tc-insert cm-comment' : 'cm-comment', attributes: { 'data-thread': m.id } }).range(m.from, m.to),
          ),
        true,
      );
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Brief highlight of one line, so the eye finds it after a jump from the PDF, the log or the outline. */
const flashLine = StateEffect.define<number | null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(flashLine)) continue;
      value = effect.value === null ? Decoration.none : Decoration.set([Decoration.line({ class: 'cm-flash-line' }).range(effect.value)]);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const COMMANDS = [
  'section', 'subsection', 'subsubsection', 'paragraph', 'chapter', 'part', 'label', 'ref', 'eqref', 'pageref', 'cite',
  'textbf', 'textit', 'texttt', 'emph', 'underline', 'footnote', 'caption', 'includegraphics', 'input', 'include',
  'usepackage', 'documentclass', 'newcommand', 'renewcommand', 'title', 'author', 'date', 'maketitle', 'tableofcontents',
  'item', 'centering', 'hline', 'toprule', 'midrule', 'bottomrule', 'frac', 'sqrt', 'sum', 'int', 'prod', 'lim', 'infty',
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'theta', 'lambda', 'mu', 'pi', 'sigma', 'phi', 'omega',
  'partial', 'nabla', 'times', 'cdot', 'cdots', 'ldots', 'leq', 'geq', 'neq', 'approx', 'equiv', 'rightarrow', 'leftarrow',
  'Rightarrow', 'mathbb', 'mathbf', 'mathrm', 'mathcal', 'left', 'right', 'quad', 'qquad', 'bibliography',
  'bibliographystyle', 'newpage', 'clearpage', 'noindent', 'vspace', 'hspace', 'today', 'LaTeX', 'TeX', 'url', 'href',
];
const ENVIRONMENTS = [
  'document', 'equation', 'equation*', 'align', 'align*', 'itemize', 'enumerate', 'description', 'figure', 'table',
  'tabular', 'center', 'abstract', 'quote', 'verbatim', 'theorem', 'proof', 'lemma', 'definition', 'cases', 'matrix',
  'pmatrix', 'bmatrix', 'tikzpicture', 'minipage', 'frame', 'thebibliography', 'gather', 'multline', 'lstlisting',
];
const PACKAGES = [
  'amsmath', 'amssymb', 'amsthm', 'mathtools', 'bm', 'graphicx', 'xcolor', 'hyperref', 'cleveref', 'geometry', 'booktabs',
  'multirow', 'array', 'tabularx', 'longtable', 'caption', 'subcaption', 'float', 'enumitem', 'siunitx', 'tikz',
  'pgfplots', 'listings', 'minted', 'algorithm', 'algpseudocode', 'biblatex', 'natbib', 'url', 'fontenc', 'inputenc',
  'babel', 'microtype', 'fancyhdr', 'titlesec', 'setspace', 'parskip', 'luatexja', 'luatexja-fontspec', 'fontspec',
  'otf', 'pxjahyper', 'physics', 'ascmac', 'comment', 'here', 'wrapfig', 'appendix', 'csquotes',
];

/** What the editor needs to know about the rest of the project. */
export interface EditorContext {
  /** A commented stretch of text was clicked. */
  onThread?: (id: string) => void;
  /** The local user changed the text. */
  onUserEdit?: (edits: UserEdit[]) => void;
  onCompile: () => void;
  /** Show where the cursor is in the PDF. */
  onShowInPdf: () => void;
  labels: () => string[];
  citations: () => { key: string; detail?: string }[];
  textFiles: () => string[];
  assetFiles: () => string[];
  /** Store a pasted or dropped image and return its project path. */
  onImage: (file: File) => Promise<string | null>;
}

export interface LineProblem {
  line: number;
  level: 'error' | 'warning';
  message: string;
}

const commandCompletions: Completion[] = [
  ...ENVIRONMENTS.map((env) =>
    snippetCompletion(`\\begin{${env}}\n\t\${}\n\\end{${env}}`, { label: `\\begin{${env}}`, type: 'keyword', boost: 1 }),
  ),
  ...COMMANDS.map((c) => ({ label: '\\' + c, type: 'function' })),
];

/** Complete "\begin{name" into the whole environment, reusing an auto-inserted closing brace. */
function environmentCompletion(name: string): Completion {
  return {
    label: name,
    type: 'keyword',
    apply: (view, _completion, from, to) => {
      const line = view.state.doc.lineAt(from);
      const indent = line.text.match(/^\s*/)![0];
      const end = view.state.sliceDoc(to, to + 1) === '}' ? to + 1 : to;
      const head = `${name}}\n${indent}\t`;
      view.dispatch({
        changes: { from, to: end, insert: `${head}\n${indent}\\end{${name}}` },
        selection: { anchor: from + head.length },
      });
    },
  };
}

function completionSource(ctx: EditorContext) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);

    // Inside the braces of a command: complete from what the project actually contains.
    const arg = before.match(/\\([a-zA-Z]+)\*?(?:\[[^\]]*\])*\{([^{}]*)$/);
    if (arg) {
      const [, command, value] = arg;
      const typed = value.slice(value.lastIndexOf(',') + 1).replace(/^\s+/, '');
      const from = context.pos - typed.length;
      let options: Completion[] | null = null;
      if (/cite/i.test(command)) {
        options = ctx.citations().map((c) => ({ label: c.key, detail: c.detail, type: 'constant' }));
      } else if (/^(ref|eqref|pageref|autoref|cref|Cref|nameref|vref|labelcref)$/.test(command)) {
        options = ctx.labels().map((label) => ({ label, type: 'variable' }));
      } else if (/^(input|include|subfile|subimport)$/.test(command)) {
        options = ctx.textFiles().filter((p) => /\.(tex|ltx)$/i.test(p)).map((p) => ({ label: p.replace(/\.tex$/i, ''), type: 'text' }));
      } else if (/^(includegraphics|includesvg|includepdf)$/.test(command)) {
        options = ctx.assetFiles().filter((p) => /\.(png|jpe?g|pdf|eps|svg)$/i.test(p)).map((p) => ({ label: p, type: 'text' }));
      } else if (/^(bibliography|addbibresource)$/.test(command)) {
        const strip = command === 'bibliography';
        options = ctx.textFiles().filter((p) => /\.bib$/i.test(p)).map((p) => ({ label: strip ? p.replace(/\.bib$/i, '') : p, type: 'text' }));
      } else if (/^(usepackage|RequirePackage)$/.test(command)) {
        options = PACKAGES.map((label) => ({ label, type: 'namespace' }));
      } else if (command === 'begin') {
        options = ENVIRONMENTS.map(environmentCompletion);
      } else if (command === 'end') {
        options = ENVIRONMENTS.map((label) => ({ label, type: 'keyword' }));
      }
      if (options) return { from, options, validFor: /^[^{},\s]*$/ };
    }

    const word = context.matchBefore(/\\[a-zA-Z*{]*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    return { from: word.from, options: commandCompletions, validFor: /^\\[a-zA-Z*{]*$/ };
  };
}

/** Enter right after a hand-typed "\begin{x}" also writes the matching "\end{x}". */
const closeEnvironment: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.head);
  if (line.text.slice(range.head - line.from).trim() !== '') return false;
  const m = line.text.slice(0, range.head - line.from).match(/^(\s*).*\\begin\{([^{}]+)\}(?:\[[^\]]*\]|\{[^{}]*\})*\s*$/);
  if (!m) return false;
  const [, indent, name] = m;
  if (name === 'document') return false;
  // Count what follows: if this environment is already closed somewhere below, leave it alone.
  const rest = state.sliceDoc(line.to, Math.min(state.doc.length, line.to + 20_000));
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const opens = (rest.match(new RegExp(`\\\\begin\\{${escaped}\\}`, 'g')) ?? []).length;
  const closes = (rest.match(new RegExp(`\\\\end\\{${escaped}\\}`, 'g')) ?? []).length;
  if (closes > opens) return false;
  const head = `\n${indent}\t`;
  view.dispatch({
    changes: { from: range.head, to: line.to, insert: `${head}\n${indent}\\end{${name}}` },
    selection: { anchor: range.head + head.length },
    userEvent: 'input',
    scrollIntoView: true,
  });
  return true;
};

/** Ctrl/Cmd+B and +I: wrap the selection, or drop an empty command with the cursor inside. */
function wrapWith(command: string): Command {
  return (view) => {
    const open = `\\${command}{`;
    view.dispatch(
      view.state.changeByRange((range) => ({
        changes: [
          { from: range.from, insert: open },
          { from: range.to, insert: '}' },
        ],
        range: range.empty
          ? EditorSelection.cursor(range.from + open.length)
          : EditorSelection.range(range.from + open.length, range.to + open.length),
      })),
      { userEvent: 'input', scrollIntoView: true },
    );
    return true;
  };
}

/** A single CodeMirror view that is re-pointed at whichever Y.Text is currently open. */
export class Editor {
  readonly view: EditorView;
  private undoManagers = new WeakMap<Y.Text, Y.UndoManager>();
  private current: Y.Text | null = null;
  private problems: LineProblem[] = [];
  private flashTimer = 0;

  constructor(parent: HTMLElement, private awareness: Awareness, private ctx: EditorContext, private readOnly = false) {
    this.view = new EditorView({ parent, state: EditorState.create({ doc: '' }) });
    // Display settings apply to the open file at once, without losing the cursor or undo history.
    window.addEventListener('wl:prefs', () => {
      if (this.current) this.view.dispatch({ effects: [this.display.reconfigure(this.displayExtensions()), this.keys.reconfigure(this.keyExtensions())] });
    });
  }

  private display = new Compartment();
  private latex = false;

  /** Wrap the selection in a command such as \\textbf{…}. */
  wrap(command: string): void {
    if (!this.current || this.readOnly) return;
    wrapWith(command)(this.view);
    this.view.focus();
  }
  private keys = new Compartment();
  private marks: Mark[] = [];

  /** Vim and Emacs bindings must come before the default keymaps to take precedence. */
  private keyExtensions(): Extension {
    const mode = loadPrefs().keymap;
    return mode === 'vim' ? vim() : mode === 'emacs' ? emacs() : [];
  }

  /** Highlight the commented stretches of the open file. */
  setMarks(marks: Mark[]): void {
    this.marks = marks;
    if (this.current) this.view.dispatch({ effects: setMarks.of(marks) });
  }

  selection(): { from: number; to: number } {
    const { from, to } = this.view.state.selection.main;
    return { from, to };
  }

  /** Put text at the cursor (replacing the selection) and keep typing after it. */
  insert(text: string): void {
    if (!this.current || this.readOnly) return;
    this.view.dispatch(this.view.state.replaceSelection(text));
    this.view.focus();
  }

  private displayExtensions(): Extension[] {
    const prefs = loadPrefs();
    return [
      prefs.wrap ? EditorView.lineWrapping : [],
      prefs.visual && this.latex ? [visualMode, visualTheme] : [],
      EditorView.contentAttributes.of({ 'aria-label': 'ソースコード', tabindex: '0', spellcheck: String(prefs.spellcheck) }),
    ];
  }

  private insertImages(files: File[], pos: number): void {
    void (async () => {
      for (const file of files) {
        const path = await this.ctx.onImage(file);
        if (!path) continue;
        const at = Math.min(pos, this.view.state.doc.length);
        const insert = `\\includegraphics[width=\\linewidth]{${path}}`;
        this.view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: 'input' });
        pos = at + insert.length;
      }
      this.view.focus();
    })();
  }

  private extensions(text: Y.Text, latex: boolean): Extension[] {
    let undoManager = this.undoManagers.get(text);
    if (!undoManager) {
      undoManager = new Y.UndoManager(text);
      this.undoManagers.set(text, undoManager);
    }
    const run = (fn: () => void): Command => () => {
      fn();
      return true;
    };
    const images = (list: FileList | undefined | null) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    return [
      this.keys.of(this.keyExtensions()),
      markField,
      // Report what the local user typed or removed (not what arrives from collaborators).
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || !this.ctx.onUserEdit) return;
        const edits: UserEdit[] = [];
        update.transactions.forEach((tr, index) => {
          const event = tr.annotation(Transaction.userEvent);
          if (!event || !tr.docChanged) return;
          tr.changes.iterChanges((fromA, toA, fromB, toB) => {
            // Positions are reported in the final document: carry them through whatever came after.
            let from = fromB;
            let to = toB;
            for (const later of update.transactions.slice(index + 1)) {
              from = later.changes.mapPos(from, 1);
              to = Math.max(from, later.changes.mapPos(to, -1));
            }
            edits.push({ from, to, deleted: tr.startState.sliceDoc(fromA, toA), forward: event === 'delete.forward' });
          });
        });
        if (edits.length) this.ctx.onUserEdit(edits);
      }),
      EditorView.domEventHandlers({
        click: (event) => {
          const id = (event.target as HTMLElement).closest?.('.cm-comment')?.getAttribute('data-thread');
          if (id && this.view.state.selection.main.empty) this.ctx.onThread?.(id);
          return false;
        },
      }),
      Prec.high(
        keymap.of([
          { key: 'Mod-s', run: run(this.ctx.onCompile), preventDefault: true },
          { key: 'Mod-Enter', run: run(this.ctx.onCompile), preventDefault: true },
          { key: 'Mod-j', run: run(this.ctx.onShowInPdf), preventDefault: true },
          ...(latex
            ? [
                { key: 'Mod-b', run: wrapWith('textbf'), preventDefault: true },
                { key: 'Mod-i', run: wrapWith('textit'), preventDefault: true },
                { key: 'Enter', run: closeEnvironment },
              ]
            : []),
        ]),
      ),
      keymap.of([indentWithTab]),
      basicSetup,
      this.display.of(this.displayExtensions()),
      theme,
      syntaxHighlighting(highlight),
      lintGutter(),
      flashField,
      latex
        ? [
            StreamLanguage.define(stex),
            EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{', '$'] } }]),
            autocompletion({ override: [completionSource(this.ctx)], activateOnTyping: true }),
          ]
        : [],
      EditorView.domEventHandlers({
        paste: (event, view) => {
          const files = images(event.clipboardData?.files);
          if (files.length === 0) return false;
          event.preventDefault();
          this.insertImages(files, view.state.selection.main.head);
          return true;
        },
        drop: (event, view) => {
          const files = images(event.dataTransfer?.files);
          if (files.length === 0) return false;
          event.preventDefault();
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
          this.insertImages(files, pos);
          return true;
        },
      }),
      // Viewers can read, select and search, but their keystrokes never reach the document.
      this.readOnly ? EditorState.readOnly.of(true) : [],
      yCollab(text, this.awareness, { undoManager }),
    ];
  }

  open(text: Y.Text, path: string): void {
    if (this.current === text) return;
    this.current = text;
    this.problems = [];
    const latex = /\.(tex|ltx|sty|cls|dtx|ins|def|clo|tikz|pgf|bib)$/i.test(path);
    this.latex = latex;
    this.view.setState(EditorState.create({ doc: text.toString(), extensions: this.extensions(text, latex) }));
    this.marks = [];
  }

  close(): void {
    this.current = null;
    this.awareness.setLocalStateField('cursor', null);
    this.view.setState(EditorState.create({ doc: '' }));
  }

  get openText(): Y.Text | null {
    return this.current;
  }

  /** Mark the lines the last compile complained about in the open file. */
  setProblems(problems: LineProblem[]): void {
    this.problems = problems;
    if (!this.current) return;
    const doc = this.view.state.doc;
    const diagnostics: Diagnostic[] = problems
      .filter((p) => p.line >= 1 && p.line <= doc.lines)
      .map((p) => {
        const line = doc.line(p.line);
        const indent = line.text.length - line.text.trimStart().length;
        return { from: Math.min(line.from + indent, line.to), to: line.to, severity: p.level, message: p.message };
      });
    this.view.dispatch(setDiagnostics(this.view.state, diagnostics));
  }

  /** 1-based line and 0-based column of the cursor. */
  cursor(): { line: number; column: number } {
    const head = this.view.state.selection.main.head;
    const line = this.view.state.doc.lineAt(head);
    return { line: line.number, column: head - line.from };
  }

  private reveal(pos: number): void {
    const line = this.view.state.doc.lineAt(pos);
    this.view.dispatch({
      selection: { anchor: pos },
      effects: [EditorView.scrollIntoView(pos, { y: 'center' }), flashLine.of(line.from)],
    });
    this.view.focus();
    clearTimeout(this.flashTimer);
    const view = this.view;
    this.flashTimer = window.setTimeout(() => view.dispatch({ effects: flashLine.of(null) }), 1200);
  }

  gotoLine(line: number, column = 0): void {
    const doc = this.view.state.doc;
    const info = doc.line(Math.max(1, Math.min(doc.lines, line)));
    this.reveal(Math.min(info.from + Math.max(0, column), info.to));
  }

  gotoIndex(index: number): void {
    this.reveal(Math.max(0, Math.min(this.view.state.doc.length, index)));
  }

  focus(): void {
    this.view.focus();
  }
}
