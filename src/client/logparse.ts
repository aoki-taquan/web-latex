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

const HINTS: [RegExp, string][] = [
  [/Undefined control sequence/, 'コマンド名の打ち間違いか、必要なパッケージの \\usepackage 忘れかもしれません。'],
  [/Missing \$ inserted/, '数式モードの外で数式用の記号（_ ^ など）を使っています。$...$ で囲んでください。'],
  [/File `([^']+)' not found/, 'ファイルが見つかりません。ファイル名とフォルダ、アップロード済みかを確認してください。'],
  [/LaTeX Error: Environment (\S+) undefined/, 'この環境を定義するパッケージが読み込まれていないか、名前が間違っています。'],
  [/\\begin\{([^}]+)\} on input line \d+ ended by \\end\{([^}]+)\}/, '\\begin と \\end の組み合わせが合っていません。'],
  [/Missing \\begin\{document\}/, '\\begin{document} より前に本文が書かれています。'],
  [/Runaway argument|Paragraph ended before/, '閉じ括弧 } が足りない可能性があります。'],
  [/Extra alignment tab/, '表の列数より & が多くなっています。'],
  [/Misplaced alignment tab character &/, '& は表や align 環境の中でだけ使えます。文字として出すには \\& と書きます。'],
  [/Too many \}'s|Extra \}/, '閉じ括弧 } が多すぎます。'],
  [/Missing \} inserted|Missing \{ inserted/, '括弧 { } の対応が崩れています。'],
  [/Double (sub|super)script/, '添字が二重になっています。{ } でまとめてください。'],
  [/Citation `([^']+)'.* undefined/, '.bib ファイルにこのキーがあるか確認してください。'],
  [/Reference `([^']+)'.* undefined/, '対応する \\label がありません。'],
  [/There's no line here to end/, '行の無いところで \\\\ を使っています。'],
  [/Emergency stop|Fatal error/, 'これより前のエラーが原因で処理が止まりました。最初のエラーから直してください。'],
  [/Unicode character .* not set up for use with LaTeX|Package inputenc Error/, 'pdfLaTeX では扱えない文字です。日本語を含むなら LuaLaTeX か upLaTeX を選んでください。'],
  [/Font .* not found|cannot be found/, 'フォントが見つかりません。フォント名を確認してください。'],
];

/** A plain-language pointer for the errors people hit most. */
export function hintFor(message: string): string | null {
  for (const [pattern, hint] of HINTS) if (pattern.test(message)) return hint;
  return null;
}
