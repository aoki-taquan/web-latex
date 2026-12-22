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

