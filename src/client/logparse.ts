export interface Problem {
  level: 'error' | 'warning';
  message: string;
  file?: string;
  line?: number;
}

/**
 * Pull the interesting lines out of a TeX log. Compiles run with -file-line-error and a huge
 * max_print_line, so errors arrive as single "file:line: message" lines.
 */
export function parseLog(log: string): Problem[] {
  const problems: Problem[] = [];
  const lines = log.split(/\r?\n/);
  const seen = new Set<string>();
  const push = (p: Problem) => {
    const key = `${p.level}|${p.file}|${p.line}|${p.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    problems.push(p);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(?:\.\/)?([^\s:()][^:()]*\.\w+):(\d+): (.+)$/))) {
      let message = m[3];
      // "Undefined control sequence." is followed by the offending source line.
      if (/Undefined control sequence/.test(message)) {
        const ctx = lines.slice(i + 1, i + 4).find((l) => /^l\.\d+/.test(l));
        const cs = ctx?.match(/(\\[A-Za-z@]+|\\.)\s*$/);
        if (cs) message += ` ${cs[1]}`;
      }
      push({ level: 'error', file: m[1], line: Number(m[2]), message });
    } else if ((m = line.match(/^! (.+)$/))) {
      const ctx = lines.slice(i + 1, i + 8).find((l) => /^l\.\d+/.test(l));
      const ln = ctx?.match(/^l\.(\d+)/);
      push({ level: 'error', message: m[1], line: ln ? Number(ln[1]) : undefined });
    } else if ((m = line.match(/^(?:LaTeX|pdfTeX|Class \S+|Package \S+) [Ww]arning:? (.+)$/))) {
      let message = m[1];
      // Package warnings continue on following "(pkg)   text" lines.
      while (i + 1 < lines.length && /^\(\S+\)\s{2,}/.test(lines[i + 1])) {
        message += ' ' + lines[++i].replace(/^\(\S+\)\s+/, '');
      }
      const ln = message.match(/on input line (\d+)/);
      push({ level: 'warning', message: message.replace(/\s+/g, ' '), line: ln ? Number(ln[1]) : undefined });
    } else if ((m = line.match(/^((?:Over|Under)full \\[hv]box .*?) (?:in paragraph )?at lines (\d+)--\d+/))) {
      push({ level: 'warning', message: m[1], line: Number(m[2]) });
    }
  }
  return problems;
}
