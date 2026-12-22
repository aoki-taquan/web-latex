import type { Engine, TemplateId } from '../shared/protocol';

export interface Template {
  engine: Engine;
  files: Record<string, string>;
}

const BIB = `@book{knuth1984texbook,
  author    = {Donald E. Knuth},
  title     = {The {\\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984},
}
`;

const jaBody = `\\title{はじめての文書}
\\author{著者名}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{はじめに}
これは共同編集できる \\LaTeX{} 文書です。URL を共有すると、他の人と同時に編集できます。

\\section{数式}
ガウス積分は次のとおりです。
\\begin{equation}
  \\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
\\end{equation}

\\section{参考文献}
詳しくは \\cite{knuth1984texbook} を参照してください。

\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`;

export const TEMPLATES: Record<TemplateId, Template> = {
  'ja-lualatex': {
    engine: 'lualatex',
    files: {
      'main.tex': `\\documentclass[a4paper]{ltjsarticle}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

${jaBody}`,
      'refs.bib': BIB,
    },
  },
  'ja-uplatex': {
    engine: 'uplatex',
    files: {
      'main.tex': `\\documentclass[uplatex,dvipdfmx,a4paper]{jsarticle}
\\usepackage{amsmath,amssymb}
\\usepackage[dvipdfmx]{graphicx}
\\usepackage[dvipdfmx]{hyperref}
\\usepackage{pxjahyper}

${jaBody}`,
      'refs.bib': BIB,
    },
  },
  'en-pdflatex': {
    engine: 'pdflatex',
    files: {
      'main.tex': `\\documentclass[a4paper]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

\\title{My First Document}
\\author{Author}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Introduction}
This is a collaboratively edited \\LaTeX{} document. Share the URL to edit together.

\\section{Mathematics}
\\begin{equation}
  \\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
\\end{equation}

\\section{References}
See \\cite{knuth1984texbook}.

\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`,
      'refs.bib': BIB,
    },
  },
  blank: {
    engine: 'pdflatex',
    files: {
      'main.tex': `\\documentclass{article}

\\begin{document}

Hello, world!

\\end{document}
`,
    },
  },
};
