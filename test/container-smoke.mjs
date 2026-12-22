// Exercises a running compile server (the container image) over HTTP:
//   COMPILER_URL=http://127.0.0.1:8080 node test/container-smoke.mjs
// Every engine the UI offers must turn a small document into a PDF, and SyncTeX must answer.

const base = process.env.COMPILER_URL ?? 'http://127.0.0.1:8080';
const bib = '@book{knuth,author={Donald E. Knuth},title={The TeXbook},publisher={Addison-Wesley},year={1984}}';
const english = '\\documentclass{article}\n\\begin{document}\nHello \\cite{knuth}\n\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n';

const cases = [
  { name: 'pdflatex + bibtex', engine: 'pdflatex', files: { 'main.tex': english, 'refs.bib': bib } },
  { name: 'xelatex', engine: 'xelatex', files: { 'main.tex': '\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\nHello XeLaTeX\n\\end{document}\n' } },
  { name: 'lualatex (Japanese)', engine: 'lualatex', files: { 'main.tex': '\\documentclass{ltjsarticle}\n\\begin{document}\n日本語の文書です。\n\\end{document}\n' } },
  {
    name: 'uplatex + dvipdfmx + upbibtex',
    engine: 'uplatex',
    files: {
      'main.tex': '\\documentclass[uplatex,dvipdfmx]{jsarticle}\n\\usepackage[dvipdfmx]{hyperref}\n\\usepackage{pxjahyper}\n\\begin{document}\n\\section{はじめに}\n日本語 \\cite{knuth}\n\\bibliographystyle{jplain}\\bibliography{refs}\n\\end{document}\n',
      'refs.bib': bib,
    },
  },
  { name: 'platex + dvipdfmx', engine: 'platex', files: { 'main.tex': '\\documentclass[dvipdfmx]{jsarticle}\n\\begin{document}\n日本語の文書です。\n\\end{document}\n' } },
  { name: 'latexmkrc decides the engine', engine: 'latexmkrc', files: { latexmkrc: '$pdf_mode = 4;\n', 'main.tex': '\\documentclass{ltjsarticle}\n\\begin{document}\n設定ファイル経由\n\\end{document}\n' } },
  {
    name: 'shell escape (minted) from a sub-directory main file',
    engine: 'pdflatex',
    main: 'paper/main.tex',
    files: { 'paper/main.tex': '\\documentclass{article}\n\\usepackage{minted}\n\\begin{document}\n\\begin{minted}{python}\nprint("hi")\n\\end{minted}\n\\end{document}\n' },
  },
];

async function post(path, body) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
  return res.json();
}

let failed = 0;
for (const c of cases) {
  const main = c.main ?? 'main.tex';
  const files = Object.entries(c.files).map(([path, text]) => ({ path, text }));
  const started = Date.now();
  const result = await post('/compile', { files, main, engine: c.engine, clean: true, timeoutSec: 240 });
  const isPdf = result.pdfBase64 ? Buffer.from(result.pdfBase64, 'base64').subarray(0, 5).toString() === '%PDF-' : false;
  const ok = result.ok && isPdf;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  if (!ok) {
    failed++;
    console.log((result.log || result.output || '').split('\n').filter((l) => /^!|:\d+: |not found|Error/.test(l)).slice(0, 15).join('\n'));
  }
}

// SyncTeX in both directions on a document whose layout is known.
await post('/compile', { files: [{ path: 'main.tex', text: '\\documentclass{article}\n\\begin{document}\nFirst paragraph.\n\nSecond paragraph.\n\\end{document}\n' }], main: 'main.tex', engine: 'pdflatex', clean: true });
const view = (await post('/synctex', { mode: 'view', main: 'main.tex', file: 'main.tex', line: 5, column: 0 })).result;
const edit = view ? (await post('/synctex', { mode: 'edit', main: 'main.tex', page: view.page, x: view.h + 5, y: view.v - 2 })).result : null;
const syncOk = view?.page === 1 && edit?.file === 'main.tex' && edit.line === 5;
console.log(`${syncOk ? 'ok  ' : 'FAIL'} synctex view -> ${JSON.stringify(view)}, edit -> ${JSON.stringify(edit)}`);
if (!syncOk) failed++;

// A runaway document is killed at the time limit and the server stays usable.
const loop = await post('/compile', { files: [{ path: 'main.tex', text: '\\documentclass{article}\\begin{document}\\loop\\iftrue\\repeat\\end{document}' }], main: 'main.tex', engine: 'pdflatex', clean: true, timeoutSec: 5 });
console.log(`${loop.timedOut ? 'ok  ' : 'FAIL'} timeout kills a runaway compile`);
if (!loop.timedOut) failed++;

// Paths may not escape the project directory.
const escape = await fetch(base + '/compile', { method: 'POST', body: JSON.stringify({ files: [{ path: '../evil.tex', text: 'x' }], main: 'main.tex' }) });
console.log(`${escape.status === 400 ? 'ok  ' : 'FAIL'} path traversal is refused (${escape.status})`);
if (escape.status !== 400) failed++;

process.exit(failed ? 1 : 0);
