# Compile sandbox for web-latex.
#
# TEXLIVE_IMAGE is the TeX Live base image (Debian based, from https://hub.docker.com/r/texlive/texlive):
#   texlive/texlive:latest-full   everything (default; needs instance_type standard-2 or larger for the disk)
#   texlive/texlive:latest-medium / latest-small / latest-basic   smaller images, fewer packages
ARG TEXLIVE_IMAGE=texlive/texlive:latest-full

FROM node:22-bookworm-slim AS node

FROM ${TEXLIVE_IMAGE}

# The image already ships perl/python (latexmk, pygments). Only a node binary is added for the server.
COPY --from=node /usr/local/bin/node /usr/local/bin/node

ENV PORT=8080 \
    WORK_ROOT=/work \
    HOME=/work \
    NODE_ENV=production

# tini reaps TeX child processes that outlive a timed-out compile; libstdc++ is what the node binary links to.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /work/project /app
COPY server/server.mjs /app/server.mjs

# Build the font caches now rather than during someone's first compile in every fresh container:
# the LuaTeX font-name database, fontconfig's cache (XeLaTeX), and the per-font caches of the default
# Latin and Japanese fonts, by compiling one small document with each engine.
RUN (luaotfload-tool --update --quiet || true) \
    && (fc-cache -f || true) \
    && mkdir /tmp/warm && cd /tmp/warm \
    && printf '%s\n' '\documentclass{ltjsarticle}' '\begin{document}' 'warm \textbf{up} \textit{caches} $x$ 日本語\textbf{太字}' '\end{document}' > lua.tex \
    && printf '%s\n' '\documentclass{article}' '\usepackage{fontspec}' '\begin{document}' 'warm \textbf{up} \textit{caches} \texttt{mono} $x$' '\end{document}' > xe.tex \
    && (lualatex -interaction=nonstopmode lua.tex > /dev/null || true) \
    && (lualatex -interaction=nonstopmode -jobname=lua2 xe.tex > /dev/null || true) \
    && (xelatex -interaction=nonstopmode xe.tex > /dev/null || true) \
    && cd / && rm -rf /tmp/warm \
    && chmod -R a+rwX /work

WORKDIR /work
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "/app/server.mjs"]
