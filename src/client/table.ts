export interface Cell {
  /** Offsets of the cell's source within the table body. */
  from: number;
  to: number;
  text: string;
  span: number;
  /** Plain text can be edited in place; anything with commands is edited as source. */
  plain: boolean;
}

const RULE = /\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\}|cmidrule(\([^)]*\))?\{[^}]*\})/g;

/** Split a tabular body into rows of cells, remembering where each cell sits in the source. */
export function parseTable(body: string): Cell[][] {
  // Blank out comments and rules without moving anything, so offsets stay true.
  const clean = body.replace(/(?<!\\)%.*$/gm, (m) => ' '.repeat(m.length)).replace(RULE, (m) => ' '.repeat(m.length));
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let start = 0;
  const push = (end: number) => {
    const raw = clean.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const src = raw.trim();
    const multi = /^\\multicolumn\{(\d+)\}\{[^}]*\}\{([\s\S]*)\}$/.exec(src);
    const inner = multi ? multi[2] : src;
    row.push({
      from: start + lead,
      to: start + lead + src.length,
      span: multi ? Number(multi[1]) : 1,
      plain: !multi && !/\\(?![&%$#_])|[{}$]/.test(src),
      text: inner.replace(/\\(textbf|textit|emph|texttt|mathrm)\{([^}]*)\}/g, '$2').replace(/\\([&%$#_])/g, '$1'),
    });
  };
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === '\\' && clean[i + 1] === '\\') {
      push(i);
      rows.push(row);
      row = [];
      const opt = /^\\\\(\[[^\]]*\])?/.exec(clean.slice(i))!;
      i += opt[0].length - 1;
      start = i + 1;
    } else if (clean[i] === '\\') {
      i++;
    } else if (clean[i] === '&') {
      push(i);
      start = i + 1;
    }
  }
  if (clean.slice(start).trim()) {
    push(clean.length);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.text !== '') || r.length > 1);
}


export interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** Where each row's terminating \\ ends in the body (or the end of its last cell when it has none). */
function rowEnds(body: string, rows: Cell[][]): { end: number; terminated: boolean }[] {
  return rows.map((row) => {
    const last = row[row.length - 1].to;
    const m = /^\s*\\\\(\[[^\]]*\])?/.exec(body.slice(last));
    return m ? { end: last + m[0].length, terminated: true } : { end: last, terminated: false };
  });
}

const regular = (rows: Cell[][]) => rows.length > 0 && rows.every((row) => row.length === rows[0].length && row.every((cell) => cell.span === 1));

/** Changes to the body (offsets within it) that add or remove the last row or column; null when unsafe. */
export function tableEdit(body: string, action: 'addRow' | 'addColumn' | 'removeRow' | 'removeColumn'): Edit[] | null {
  const rows = parseTable(body);
  if (rows.length === 0) return null;
  const ends = rowEnds(body, rows);
  const lastEnd = ends[ends.length - 1];
  if (action === 'addRow') {
    const cols = Math.max(...rows.map((row) => row.reduce((n, cell) => n + cell.span, 0)));
    return [{ from: lastEnd.end, to: lastEnd.end, insert: `${lastEnd.terminated ? '' : ' \\\\'}\n${Array(cols).fill(' ').join(' & ')} \\\\` }];
  }
  if (action === 'removeRow') {
    if (rows.length < 2) return null;
    return [{ from: ends[ends.length - 2].end, to: lastEnd.end, insert: '' }];
  }
  if (!regular(rows)) return null;
  if (action === 'addColumn') return rows.map((row) => ({ from: row[row.length - 1].to, to: row[row.length - 1].to, insert: ' &  ' }));
  if (rows[0].length < 2) return null;
  // An emptied last cell ends right at the row's \\, which reads better with a space before it.
  return rows.map((row) => ({ from: row[row.length - 2].to, to: row[row.length - 1].to, insert: body[row[row.length - 1].to] === '\\' ? ' ' : '' }));
}

/** The column specification after adding or removing the last column, or null to leave it alone. */
export function specEdit(spec: string, action: 'addColumn' | 'removeColumn'): string | null {
  const m = /^(.*?)(\|*)$/.exec(spec)!;
  if (action === 'addColumn') return `${m[1]}${/[lcr]$/.test(m[1]) ? m[1].slice(-1) : 'l'}${m[2]}`;
  return /[lcr]$/.test(m[1]) && m[1].length > 1 ? m[1].slice(0, -1).replace(/\|$/, '') + m[2] : null;
}
