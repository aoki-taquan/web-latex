// Run with: npm test   (Node strips the TypeScript types on import.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLog } from '../src/client/logparse.ts';
import { isTextPath, normalizePath } from '../src/shared/protocol.ts';

test('file:line errors are extracted with the offending command', () => {
  const log = ['./main.tex:29: Undefined control sequence.', 'l.29 \\undefinedcmd', '', ''].join('\n');
  assert.deepEqual(parseLog(log), [
    { level: 'error', file: 'main.tex', line: 29, message: 'Undefined control sequence. \\undefinedcmd' },
  ]);
});

test('warnings and box messages are reported once', () => {
  const log = [
    "LaTeX Warning: Reference `fig:a' on page 1 undefined on input line 12.",
    "LaTeX Warning: Reference `fig:a' on page 1 undefined on input line 12.",
    'Overfull \\hbox (12.0pt too wide) in paragraph at lines 40--42',
    'Package hyperref Warning: Token not allowed in a PDF string (Unicode):',
    '(hyperref)                removing `math shift\' on input line 7.',
  ].join('\n');
  const problems = parseLog(log);
  assert.equal(problems.length, 3);
  assert.equal(problems[0].line, 12);
  assert.equal(problems[1].line, 40);
  assert.match(problems[2].message, /removing `math shift'/);
  assert.equal(problems[2].line, 7);
});

test('paths are normalised and traversal is refused', () => {
  assert.equal(normalizePath(' ./figures//plot.png '), 'figures/plot.png');
  assert.equal(normalizePath('a\\b.tex'), 'a/b.tex');
  assert.equal(normalizePath('../secret'), null);
  assert.equal(normalizePath('a/../../b'), null);
  assert.equal(normalizePath(''), null);
});

test('text vs binary detection', () => {
  assert.ok(isTextPath('main.tex'));
  assert.ok(isTextPath('latexmkrc'));
  assert.ok(isTextPath('refs.bib'));
  assert.ok(!isTextPath('figures/a.PNG'));
  assert.ok(!isTextPath('paper.pdf'));
});

import { hintFor } from '../src/client/logparse.ts';
import { diffLines } from '../src/client/diff.ts';

test('common errors get a plain-language hint', () => {
  assert.match(hintFor('Undefined control sequence. \\foo'), /usepackage/);
  assert.match(hintFor('Missing $ inserted.'), /\$/);
  assert.equal(hintFor('Something nobody has seen before'), null);
});

test('line diff keeps unchanged lines and marks the rest', () => {
  const d = diffLines('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  assert.deepEqual(d.map((l) => `${l.kind[0]}:${l.text}`), ['s:a', 'o:b', 'n:B', 's:c', 's:d', 'n:e']);
  assert.deepEqual(diffLines('x', 'x'), [{ kind: 'same', text: 'x' }]);
});

import { searchFiles } from '../src/client/textsearch.ts';

test('project search is case-insensitive and reports line and column', () => {
  const hits = searchFiles([['a.tex', 'one\nTwo Gauss\n'], ['b.tex', 'gauss']], 'gauss');
  assert.deepEqual(hits.map((h) => [h.path, h.line, h.column]), [['a.tex', 2, 4], ['b.tex', 1, 0]]);
  assert.equal(searchFiles([['a.tex', 'x']], 'x').length, 0);
});

import { countWords } from '../src/client/wordcount.ts';

test('word count skips preamble, commands, maths and comments', () => {
  const src = '\\documentclass{article}\n\\title{Ignored}\n\\begin{document}\nHello brave \\textbf{new} world $x^2$ % not this\n\\section{Intro}\n日本語です\n\\end{document}\n';
  assert.deepEqual(countWords(src), { words: 5 + 5, chars: 'Hellobravenewworld'.length + 'Intro'.length + 5 });
});

test('table cells keep their place in the source', async () => {
  const { parseTable } = await import('../src/client/table.ts');
  const body = '\\hline\nName & Qty \\\\ % header\n\\hline\nApple \\& pear & \\textbf{3} \\\\[2pt]\n\\multicolumn{2}{l}{Total} \\\\\n\\hline\n';
  const rows = parseTable(body);
  assert.deepEqual(rows.map((r) => r.map((c) => c.text)), [['Name', 'Qty'], ['Apple & pear', '3'], ['Total']]);
  assert.equal(body.slice(rows[1][0].from, rows[1][0].to), 'Apple \\& pear');
  assert.deepEqual(rows[1].map((c) => c.plain), [true, false]);
  assert.equal(rows[2][0].span, 2);
});

test('table rows and columns are added and removed in the source', async () => {
  const { tableEdit, specEdit } = await import('../src/client/table.ts');
  const body = '\\hline\nA & B \\\\\n\\hline\n1 & 2 \\\\\n\\hline\n';
  const apply = (action) => tableEdit(body, action).sort((x, y) => y.from - x.from).reduce((text, e) => text.slice(0, e.from) + e.insert + text.slice(e.to), body);
  assert.equal(apply('addRow'), '\\hline\nA & B \\\\\n\\hline\n1 & 2 \\\\\n  &   \\\\\n\\hline\n');
  assert.equal(apply('addColumn'), '\\hline\nA & B &   \\\\\n\\hline\n1 & 2 &   \\\\\n\\hline\n');
  assert.equal(apply('removeRow'), '\\hline\nA & B \\\\\n\\hline\n');
  assert.equal(apply('removeColumn'), '\\hline\nA \\\\\n\\hline\n1 \\\\\n\\hline\n');
  assert.equal(tableEdit('A & \\multicolumn{2}{c}{B} \\\\\n1 & 2 & 3 \\\\', 'addColumn'), null);
  assert.equal(specEdit('|l|r|', 'addColumn'), '|l|rr|');
  assert.equal(specEdit('lrr', 'removeColumn'), 'lr');
  assert.equal(specEdit('p{3cm}', 'removeColumn'), null);
});
