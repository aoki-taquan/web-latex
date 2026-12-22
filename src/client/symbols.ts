import { h } from './dom';

const GROUPS: [string, [string, string][]][] = [
  ['ギリシャ文字', [['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ε', '\\epsilon'], ['ζ', '\\zeta'], ['η', '\\eta'], ['θ', '\\theta'], ['κ', '\\kappa'], ['λ', '\\lambda'], ['μ', '\\mu'], ['ν', '\\nu'], ['ξ', '\\xi'], ['π', '\\pi'], ['ρ', '\\rho'], ['σ', '\\sigma'], ['τ', '\\tau'], ['φ', '\\phi'], ['χ', '\\chi'], ['ψ', '\\psi'], ['ω', '\\omega'], ['Γ', '\\Gamma'], ['Δ', '\\Delta'], ['Θ', '\\Theta'], ['Λ', '\\Lambda'], ['Π', '\\Pi'], ['Σ', '\\Sigma'], ['Φ', '\\Phi'], ['Ψ', '\\Psi'], ['Ω', '\\Omega']]],
  ['演算子', [['±', '\\pm'], ['×', '\\times'], ['÷', '\\div'], ['·', '\\cdot'], ['∘', '\\circ'], ['⊕', '\\oplus'], ['⊗', '\\otimes'], ['∑', '\\sum'], ['∏', '\\prod'], ['∫', '\\int'], ['∮', '\\oint'], ['∂', '\\partial'], ['∇', '\\nabla'], ['√', '\\sqrt{}'], ['∞', '\\infty']]],
  ['関係', [['≤', '\\leq'], ['≥', '\\geq'], ['≠', '\\neq'], ['≈', '\\approx'], ['≡', '\\equiv'], ['∼', '\\sim'], ['≪', '\\ll'], ['≫', '\\gg'], ['∝', '\\propto'], ['∈', '\\in'], ['∉', '\\notin'], ['⊂', '\\subset'], ['⊆', '\\subseteq'], ['∪', '\\cup'], ['∩', '\\cap'], ['∅', '\\emptyset']]],
  ['矢印・論理', [['→', '\\to'], ['←', '\\leftarrow'], ['↔', '\\leftrightarrow'], ['⇒', '\\Rightarrow'], ['⇐', '\\Leftarrow'], ['⇔', '\\Leftrightarrow'], ['↦', '\\mapsto'], ['↑', '\\uparrow'], ['↓', '\\downarrow'], ['∀', '\\forall'], ['∃', '\\exists'], ['¬', '\\neg'], ['∧', '\\land'], ['∨', '\\lor'], ['…', '\\dots'], ['⋯', '\\cdots'], ['ℝ', '\\mathbb{R}'], ['ℕ', '\\mathbb{N}'], ['ℤ', '\\mathbb{Z}'], ['ℂ', '\\mathbb{C}']]],
];

/** A grid of common maths symbols; clicking one inserts its command at the cursor. */
export function openSymbols(insert: (command: string) => void): void {
  if (document.querySelector('.symbols')) return;
  const dialog = h('dialog', { class: 'dialog symbols' }, h('h2', null, '記号'));
  for (const [title, symbols] of GROUPS) {
    dialog.append(
      h('h3', null, title),
      h('div', { class: 'symbol-grid' }, ...symbols.map(([glyph, command]) => h('button', { class: 'symbol', title: command, 'aria-label': command, onclick: () => insert(command) }, glyph))),
    );
  }
  dialog.append(h('p', { class: 'muted', style: 'font-size:12px' }, '数式の中で使います。続けて選べます。'), h('div', { class: 'dialog-actions' }, h('button', { class: 'btn primary', onclick: () => dialog.close() }, '閉じる')));
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  document.body.append(dialog);
  dialog.showModal();
}
