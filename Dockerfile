# syntax=docker/dockerfile:1

# Keep the Node major in sync with .nvmrc — CI runs the tests on that
# version, and Dependabot is told not to bump this major on its own.
# --platform=$BUILDPLATFORM: the output is static files, so this stage always
# runs natively on the CI runner instead of under QEMU for arm64 — only the
# nginx stage below is built per target architecture.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
# corepack installs the pnpm version pinned in package.json's packageManager field.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
# pnpm-workspace.yaml carries the build-script allow list pnpm 10+ insists on.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ARG PUBLIC_BUILD_SHA=""
ARG ASK_WORK=off
ENV PUBLIC_BUILD_SHA=$PUBLIC_BUILD_SHA
RUN node scripts/build.mjs && \
    if [ "$ASK_WORK" = off ]; then mv dist /site; else mv "dist/ask-$ASK_WORK" /site; fi

# The full image includes njs for weighted Accept-Language negotiation.
FROM nginx:1.31-alpine
# The revision lives in the image itself (read back by `docker image inspect`
# for the release receipt), not in a container label. CI already passes it.
ARG PUBLIC_BUILD_SHA=""
LABEL org.opencontainers.image.revision=$PUBLIC_BUILD_SHA
RUN sed -i '1i load_module modules/ngx_http_js_module.so;' /etc/nginx/nginx.conf
COPY deploy/language.js /etc/nginx/language.js
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
# Included by nginx.conf at exactly this path (src/deploy.test.ts checks both sides).
COPY deploy/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /site /usr/share/nginx/html
# Built into the image so every deployment gets it, not only the ones that
# copied a healthcheck block from deploy/docker-compose.example.yml. Three
# misses in a row mark the container unhealthy in `docker ps`.
HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/healthz || exit 1
