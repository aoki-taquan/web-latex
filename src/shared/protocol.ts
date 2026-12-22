// Names shared by the worker and the browser. The whole project lives in one Y.Doc:
//
//   files    Y.Map<path, Y.Text>      collaboratively edited text files
//   assets   Y.Map<path, AssetRef>    binary files; bytes live in the Durable Object, keyed by id
//   settings Y.Map                    name / mainFile / engine
//   build    Y.Map                    last compile status, written by the server only

export const Y_FILES = 'files';
export const Y_ASSETS = 'assets';
export const Y_SETTINGS = 'settings';
export const Y_BUILD = 'build';

export interface AssetRef {
  id: string;
  size: number;
}

export type Role = 'owner' | 'edit' | 'view';

/** Who may open a project besides its owner. Kept outside the Y.Doc so clients cannot edit it. */
export interface Sharing {
  /** What anyone who has the link (and passed Cloudflare Access) may do. */
  link: 'edit' | 'view' | 'none';
  /** Per-person roles by e-mail address; the higher of this and `link` applies. */
  members: Record<string, 'edit' | 'view'>;
}

export const ENGINES = ['pdflatex', 'lualatex', 'xelatex', 'uplatex', 'platex', 'latexmkrc'] as const;
export type Engine = (typeof ENGINES)[number];

export const ENGINE_LABELS: Record<Engine, string> = {
  pdflatex: 'pdfLaTeX',
  lualatex: 'LuaLaTeX',
  xelatex: 'XeLaTeX',
  uplatex: 'upLaTeX + dvipdfmx',
  platex: 'pLaTeX + dvipdfmx',
  latexmkrc: 'latexmkrc に従う',
};

export type BuildStatus = 'idle' | 'compiling' | 'success' | 'error';

export interface BuildState {
  status: BuildStatus;
  /** Incremented every time a compile finishes; clients refetch the PDF when it changes. */
  version: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  by?: string;
  hasPdf?: boolean;
  /** `version` of the build that produced the stored PDF; older than `version` when the last build failed. */
  pdfVersion?: number;
  message?: string;
}

export const TEMPLATES = ['ja-lualatex', 'ja-uplatex', 'en-pdflatex', 'ja-report', 'ja-beamer', 'en-beamer', 'en-letter', 'blank'] as const;
export type TemplateId = (typeof TEMPLATES)[number];

export const TEMPLATE_LABELS: Record<TemplateId, string> = {
  'ja-lualatex': '日本語 (LuaLaTeX)',
  'ja-uplatex': '日本語 (upLaTeX)',
  'en-pdflatex': 'English (pdfLaTeX)',
  'ja-report': '日本語レポート・論文 (章立て)',
  'ja-beamer': '日本語スライド (Beamer)',
  'en-beamer': 'Slides (Beamer)',
  'en-letter': 'Letter',
  blank: '空のプロジェクト',
};

/** Extensions opened in the text editor; everything else is stored as a binary asset. */
const TEXT_EXT = new Set([
  'tex', 'ltx', 'sty', 'cls', 'bib', 'bst', 'bbx', 'cbx', 'dtx', 'ins', 'def', 'cfg', 'clo', 'fd',
  'txt', 'md', 'csv', 'tsv', 'dat', 'json', 'yaml', 'yml', 'xml', 'svg', 'tikz', 'pgf', 'gnuplot', 'gp',
  'py', 'lua', 'sh', 'r', 'm', 'c', 'h', 'cpp', 'java', 'js', 'ts', 'rs', 'go', 'hs', 'ml', 'asy', 'mp',
  'latexmkrc', 'gitignore', 'ist', 'gst', 'lco', 'ldf', 'lbx', 'tss', 'mk', 'makefile', 'rc',
]);

export function isTextPath(path: string): boolean {
  const base = path.split('/').pop()!.toLowerCase();
  if (base === 'latexmkrc' || base === '.latexmkrc' || base === 'makefile') return true;
  const dot = base.lastIndexOf('.');
  if (dot < 0) return true;
  return TEXT_EXT.has(base.slice(dot + 1));
}

/** Normalise a user supplied path; returns null when it cannot be a project file. */
export function normalizePath(input: string): string | null {
  const parts = input.replace(/\\/g, '/').split('/').map((p) => p.trim()).filter((p) => p && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..' || /[\0-\x1f]/.test(p))) return null;
  const out = parts.join('/');
  return out.length > 512 ? null : out;
}
