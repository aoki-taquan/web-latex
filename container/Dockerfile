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

# Warm the LuaTeX font-name cache at build time so the first LuaLaTeX compile is not minutes long.
RUN (luaotfload-tool --update --quiet || true) && chmod -R a+rwX /work

WORKDIR /work
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["node", "/app/server.mjs"]
