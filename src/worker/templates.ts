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
  'ja-report': {
    engine: 'lualatex',
    files: {
      'main.tex': `\\documentclass[a4paper,report]{ltjsbook}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

\\title{レポートの題名}
\\author{著者名}
\\date{\\today}

\\begin{document}
\\maketitle
\\tableofcontents

\\input{chapters/introduction}
\\input{chapters/method}

\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`,
      'chapters/introduction.tex': `\\chapter{はじめに}
章ごとにファイルを分けています。左のファイル一覧から開けます。

背景と目的をここに書きます\\cite{knuth1984texbook}。
`,
      'chapters/method.tex': `\\chapter{方法}
\\section{準備}
式の例：
\\begin{equation}
  E = mc^2
  \\label{eq:energy}
\\end{equation}
式~\\eqref{eq:energy} のように参照できます。
`,
      'refs.bib': BIB,
    },
  },
  'ja-beamer': {
    engine: 'lualatex',
    files: {
      'main.tex': `\\documentclass[aspectratio=169]{beamer}
\\usepackage{luatexja}
\\usepackage[haranoaji]{luatexja-preset}
\\renewcommand{\\kanjifamilydefault}{\\gtdefault}
\\usetheme{Madrid}

\\title{発表の題名}
\\author{発表者}
\\date{\\today}

\\begin{document}

\\begin{frame}
  \\titlepage
\\end{frame}

\\begin{frame}{はじめに}
  \\begin{itemize}
    \\item 1 枚のスライドは \\texttt{frame} 環境で書きます
    \\item 箇条書きは \\texttt{itemize}
    \\item<2-> \\texttt{<2->} で順に表示できます
  \\end{itemize}
\\end{frame}

\\begin{frame}{数式}
  \\begin{block}{ガウス積分}
    \\[ \\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi} \\]
  \\end{block}
\\end{frame}

\\end{document}
`,
    },
  },
  'en-beamer': {
    engine: 'pdflatex',
    files: {
      'main.tex': `\\documentclass[aspectratio=169]{beamer}
\\usetheme{Madrid}

\\title{Presentation Title}
\\author{Speaker}
\\date{\\today}

\\begin{document}

\\begin{frame}
  \\titlepage
\\end{frame}

\\begin{frame}{Introduction}
  \\begin{itemize}
    \\item Each slide is a \\texttt{frame}
    \\item Lists use \\texttt{itemize}
    \\item<2-> Overlays reveal items step by step
  \\end{itemize}
\\end{frame}

\\begin{frame}{Mathematics}
  \\begin{block}{Gaussian integral}
    \\[ \\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi} \\]
  \\end{block}
\\end{frame}

\\end{document}
`,
    },
  },
  'en-letter': {
    engine: 'pdflatex',
    files: {
      'main.tex': `\\documentclass{letter}
\\signature{Your Name}
\\address{Your Street \\\\ Your City}

\\begin{document}
\\begin{letter}{Recipient Name \\\\ Recipient Street \\\\ Recipient City}

\\opening{Dear Sir or Madam,}

Write the body of the letter here.

\\closing{Yours faithfully,}

\\end{letter}
\\end{document}
`,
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
