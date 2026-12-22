import { basicSetup } from 'codemirror';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { indentWithTab } from '@codemirror/commands';
import { autocompletion, snippetCompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { tags as t } from '@lezer/highlight';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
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
  '&': { height: '100%', fontSize: '14px', backgroundColor: 'var(--surface)', color: 'var(--text)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--text)', padding: '8px 0' },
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
  '.cm-foldPlaceholder': { backgroundColor: 'var(--panel)', border: '1px solid var(--border)', color: 'var(--muted)' },
  '.cm-ySelectionInfo': { fontFamily: 'var(--sans)', fontSize: '11px', padding: '1px 4px', borderRadius: '3px 3px 3px 0', opacity: '1', top: '-1.5em' },
  '&.cm-focused': { outline: 'none' },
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
  'pmatrix', 'bmatrix', 'tikzpicture', 'minipage', 'frame', 'thebibliography',
];
const completions = [
  ...ENVIRONMENTS.map((env) =>
    snippetCompletion(`\\begin{${env}}\n\t\${}\n\\end{${env}}`, { label: `\\begin{${env}}`, type: 'keyword', boost: 1 }),
  ),
  ...COMMANDS.map((c) => ({ label: '\\' + c, type: 'function' })),
];

function latexCompletions(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/\\[a-zA-Z*{]*/);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  return { from: word.from, options: completions, validFor: /^\\[a-zA-Z*{]*$/ };
}

export interface EditorCallbacks {
  onCompile: () => void;
}

/** A single CodeMirror view that is re-pointed at whichever Y.Text is currently open. */
export class Editor {
  readonly view: EditorView;
  private undoManagers = new WeakMap<Y.Text, Y.UndoManager>();
  private current: Y.Text | null = null;

  constructor(parent: HTMLElement, private awareness: Awareness, private callbacks: EditorCallbacks) {
    this.view = new EditorView({ parent, state: EditorState.create({ doc: '' }) });
  }

  private extensions(text: Y.Text, latex: boolean): Extension[] {
    let undoManager = this.undoManagers.get(text);
    if (!undoManager) {
      undoManager = new Y.UndoManager(text);
      this.undoManagers.set(text, undoManager);
    }
    const compile = () => {
      this.callbacks.onCompile();
      return true;
    };
    return [
      keymap.of([
        { key: 'Mod-s', run: compile, preventDefault: true },
        { key: 'Mod-Enter', run: compile, preventDefault: true },
        indentWithTab,
      ]),
      basicSetup,
      EditorView.lineWrapping,
      theme,
      syntaxHighlighting(highlight),
      latex ? [StreamLanguage.define(stex), autocompletion({ override: [latexCompletions] })] : [],
      yCollab(text, this.awareness, { undoManager }),
    ];
  }

  open(text: Y.Text, path: string): void {
    if (this.current === text) return;
    this.current = text;
    const latex = /\.(tex|ltx|sty|cls|dtx|ins|def|clo|tikz|pgf|bib)$/i.test(path);
    this.view.setState(EditorState.create({ doc: text.toString(), extensions: this.extensions(text, latex) }));
  }

  close(): void {
    this.current = null;
    this.awareness.setLocalStateField('cursor', null);
    this.view.setState(EditorState.create({ doc: '' }));
  }

  get openText(): Y.Text | null {
    return this.current;
  }

  gotoLine(line: number): void {
    const doc = this.view.state.doc;
    const info = doc.line(Math.max(1, Math.min(doc.lines, line)));
    this.view.dispatch({
      selection: { anchor: info.from },
      effects: EditorView.scrollIntoView(info.from, { y: 'center' }),
    });
    this.view.focus();
  }

  focus(): void {
    this.view.focus();
  }
}
