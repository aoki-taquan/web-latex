// LaTeX compile server that runs inside the Cloudflare Container.
// No dependencies: plain Node.js so that the image only needs TeX Live + a node binary.
//
//   GET  /ping     -> health check
//   POST /compile  -> { files, main, engine, timeoutSec, clean, shellEscape }
//                     <- { ok, exitCode, timedOut, durationMs, log, output, pdfBase64 }
//   POST /synctex  -> { main, mode: 'edit', page, x, y }          <- { file, line, column } | null
//                     { main, mode: 'view', file, line, column }  <- { page, h, v, width, height } | null
//
// The project directory is kept between requests so latexmk can do incremental builds.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT || 8080);
const WORK_ROOT = path.resolve(process.env.WORK_ROOT || '/work');
const PROJECT_DIR = path.join(WORK_ROOT, 'project');
const MANIFEST = path.join(WORK_ROOT, 'manifest.json');
const MAX_BODY = Number(process.env.MAX_BODY_BYTES || 512 * 1024 * 1024);
const MAX_LOG = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT = Number(process.env.COMPILE_TIMEOUT_SEC || 300);

/** Engine -> latexmk arguments. `latexmkrc` leaves everything to the project's own latexmkrc. */
const ENGINES = {
  pdflatex: ['-pdf'],
  xelatex: ['-xelatex'],
  lualatex: ['-lualatex'],
  platex: [
    '-pdfdvi',
    '-e', "$latex='platex %O %S'",
    '-e', "$bibtex='pbibtex %O %B'",
    '-e', "$makeindex='mendex %O -o %D %S'",
    '-e', "$dvipdf='dvipdfmx %O -o %D %S'",
  ],
  uplatex: [
    '-pdfdvi',
    '-e', "$latex='uplatex %O %S'",
    '-e', "$bibtex='upbibtex %O %B'",
    '-e', "$biber='biber %O --bblencoding=utf8 -u -U --output_safechars %B'",
    '-e', "$makeindex='upmendex %O -o %D %S'",
    '-e', "$dvipdf='dvipdfmx %O -o %D %S'",
  ],
  latexmkrc: [],
};

/** Resolve a project-relative path, refusing anything that escapes the project directory. */
function safeJoin(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.includes('\0')) return null;
  const full = path.resolve(PROJECT_DIR, rel);
  if (full !== PROJECT_DIR && !full.startsWith(PROJECT_DIR + path.sep)) return null;
  if (full === PROJECT_DIR) return null;
  return full;
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(MANIFEST, 'utf8'));
  } catch {
    return [];
  }
}

async function removeEmptyDirs(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) await removeEmptyDirs(path.join(dir, e.name));
  }
  if (dir !== PROJECT_DIR) {
    try {
      if ((await readdir(dir)).length === 0) await rm(dir, { recursive: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * Bring the project directory in line with the request. Files are only rewritten when their
 * content changed so that latexmk's dependency tracking sees real modifications only.
 */
async function syncFiles(files, clean) {
  if (clean) await rm(PROJECT_DIR, { recursive: true, force: true });
  await mkdir(PROJECT_DIR, { recursive: true });

  const previous = clean ? [] : await readManifest();
  const current = [];
  for (const f of files) {
    const full = safeJoin(f.path);
    if (!full) throw new HttpError(400, `invalid file path: ${JSON.stringify(f.path)}`);
    const data =
      typeof f.base64 === 'string' ? Buffer.from(f.base64, 'base64') : Buffer.from(String(f.text ?? ''), 'utf8');
    current.push(f.path);
    let same = false;
    try {
      const old = await readFile(full);
      same = old.equals(data);
    } catch {
      /* new file */
    }
    if (!same) {
      await mkdir(path.dirname(full), { recursive: true });
      // A build product (or a directory) may be squatting on the path.
      await rm(full, { recursive: true, force: true });
      await writeFile(full, data);
    }
  }
  const keep = new Set(current);
  for (const old of previous) {
    if (keep.has(old)) continue;
    const full = safeJoin(old);
    if (full) await rm(full, { recursive: true, force: true });
  }
  await removeEmptyDirs(PROJECT_DIR);
  await writeFile(MANIFEST, JSON.stringify(current));
}

function tail(buf, max) {
  if (buf.length <= max) return buf.toString('utf8');
  return '[... truncated ...]\n' + buf.subarray(buf.length - max).toString('utf8');
}

function run(cmd, args, { cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let timedOut = false;
    // detached => own process group, so a timeout can take down every child TeX spawned.
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (d) => {
      size += d.length;
      chunks.push(d);
      while (size > MAX_LOG * 2 && chunks.length > 1) size -= chunks.shift().length;
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: -1, timedOut, output: `failed to start ${cmd}: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? -1, timedOut, output: tail(Buffer.concat(chunks), MAX_LOG) });
    });
  });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function compile(req) {
  const started = Date.now();
  const files = Array.isArray(req.files) ? req.files : [];
  const main = String(req.main || 'main.tex');
  const engine = Object.hasOwn(ENGINES, req.engine) ? req.engine : 'pdflatex';
  const timeoutSec = Math.max(5, Number(req.timeoutSec) || DEFAULT_TIMEOUT);

  await syncFiles(files, Boolean(req.clean));

  const mainFull = safeJoin(main);
  if (!mainFull) throw new HttpError(400, 'invalid main file');
  try {
    await stat(mainFull);
  } catch {
    return {
      ok: false,
      exitCode: -1,
      timedOut: false,
      durationMs: Date.now() - started,
      log: '',
      output: `Main file "${main}" does not exist in the project.`,
      pdfBase64: null,
    };
  }

  const args = [
    ...ENGINES[engine],
    '-interaction=nonstopmode',
    '-file-line-error',
    '-synctex=1',
    // Normally keep going after errors and still produce a PDF when possible.
    ...(req.haltOnError ? ['-latexoption=-halt-on-error'] : ['-f']),
    ...(req.shellEscape === false ? ['-no-shell-escape'] : ['-shell-escape']),
    main,
  ];
  const env = {
    ...process.env,
    // Deliberately permissive: this container is a per-project sandbox.
    openout_any: 'a',
    openin_any: 'a',
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    HOME: process.env.HOME || WORK_ROOT,
  };

  const base = path.basename(main).replace(/\.[^.]+$/, '');
  const pdfPath = path.join(PROJECT_DIR, base + '.pdf');
  const before = await stat(pdfPath).then((s) => s.mtimeMs, () => 0);

  const result = await run('latexmk', args, { cwd: PROJECT_DIR, timeoutMs: timeoutSec * 1000, env });

  let log = '';
  try {
    log = tail(await readFile(path.join(PROJECT_DIR, base + '.log')), MAX_LOG);
  } catch {
    /* no log produced */
  }

  let pdfBase64 = null;
  try {
    const s = await stat(pdfPath);
    // Only hand back a PDF this run actually produced or confirmed up to date.
    if (s.size > 0 && (s.mtimeMs > before || result.exitCode === 0)) {
      pdfBase64 = (await readFile(pdfPath)).toString('base64');
    }
  } catch {
    /* no pdf */
  }

  let output = result.output;
  if (result.timedOut) output += `\n\n*** Compile timed out after ${timeoutSec}s and was killed. ***\n`;

  return {
    ok: result.exitCode === 0 && !result.timedOut && pdfBase64 !== null,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: Date.now() - started,
    engine,
    log,
    output,
    pdfBase64,
  };
}

/** Map between a spot in the PDF and a source line using the .synctex.gz the last compile left. */
async function synctex(req) {
  const base = path.basename(String(req.main || 'main.tex')).replace(/\.[^.]+$/, '');
  const pdf = base + '.pdf';
  const opts = { cwd: PROJECT_DIR, timeoutMs: 15_000, env: process.env };
  const field = (text, name) => {
    const m = text.match(new RegExp(`^${name}:(.*)$`, 'm'));
    return m ? m[1].trim() : null;
  };
  if (req.mode === 'edit') {
    const spec = `${Number(req.page) || 1}:${Number(req.x) || 0}:${Number(req.y) || 0}:${pdf}`;
    const { output } = await run('synctex', ['edit', '-o', spec], opts);
    const input = field(output, 'Input');
    const line = Number(field(output, 'Line'));
    if (!input || !line) return null;
    const file = path.relative(PROJECT_DIR, path.resolve(PROJECT_DIR, input));
    if (file.startsWith('..')) return null; // a class or package file outside the project
    return { file, line, column: Math.max(0, Number(field(output, 'Column')) || 0) };
  }
  if (req.mode === 'view') {
    if (!safeJoin(req.file)) return null;
    // TeX records the main file as "./main.tex" and inputs as typed; try the likely spellings.
    for (const name of [`./${req.file}`, req.file, path.join(PROJECT_DIR, req.file)]) {
      const spec = `${Number(req.line) || 1}:${Number(req.column) || 0}:${name}`;
      const { output } = await run('synctex', ['view', '-i', spec, '-o', pdf], opts);
      const page = Number(field(output, 'Page'));
      if (!page) continue;
      return {
        page,
        h: Number(field(output, 'h')) || 0,
        v: Number(field(output, 'v')) || 0,
        width: Number(field(output, 'W')) || 0,
        height: Number(field(output, 'H')) || 0,
      };
    }
  }
  return null;
}

// Compiles share one working directory, so run them strictly one after another.
let queue = Promise.resolve();
function enqueue(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': data.length });
  res.end(data);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && (url.pathname === '/ping' || url.pathname === '/')) {
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/compile') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      return send(res, 200, await enqueue(() => compile(body)));
    }
    if (req.method === 'POST' && url.pathname === '/synctex') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      return send(res, 200, { result: await synctex(body) });
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof SyntaxError ? 400 : 500;
    send(res, status, { error: String(err?.message || err) });
  }
});

server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 0;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`latex compile server listening on :${PORT} (work root ${WORK_ROOT})`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
