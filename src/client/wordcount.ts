/** Rough word count of LaTeX source: commands, comments and maths are left out; CJK counts per character. */
export function countWords(source: string): { words: number; chars: number } {
  const body = source.includes('\\begin{document}') ? source.slice(source.indexOf('\\begin{document}') + 16) : source;
  const text = body
    .replace(/\\end\{document\}[\s\S]*$/, '')
    .replace(/(^|[^\\])%.*$/gm, '$1')
    .replace(/\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math|verbatim|lstlisting|minted|tikzpicture)\*?\}[\s\S]*?\\end\{\1\*?\}/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\$[^$\n]*\$|\\\([\s\S]*?\\\)/g, ' ')
    .replace(/\\(begin|end|label|ref|eqref|cite[a-z]*|input|include|includegraphics|bibliography|bibliographystyle|usepackage|documentclass|vspace|hspace)\*?(\[[^\]]*\])*(\{[^}]*\})*/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])*/g, ' ')
    .replace(/\\./g, ' ')
    .replace(/[{}~&_^]/g, ' ');
  const cjk = text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g)?.length ?? 0;
  const latin = text.replace(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
  return { words: latin + cjk, chars: text.replace(/\s/g, '').length };
}
