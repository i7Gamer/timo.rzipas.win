FROM node:24-alpine
# The revision lives in the image (label) and in GET /api/ask/health; pass
# --build-arg GIT_REVISION=<full commit SHA>.
ARG GIT_REVISION=""
LABEL org.opencontainers.image.revision=$GIT_REVISION
ENV ASK_GIT_SHA=$GIT_REVISION
WORKDIR /app
COPY package.json ./
# src/lib/ask/gateway-image.test.ts fails when an imported file is missing here.
COPY services/ask/answer.ts services/ask/base-url.ts services/ask/health.ts services/ask/llama.ts services/ask/local-profile.ts services/ask/model.ts services/ask/ollama.ts services/ask/server.ts ./services/ask/
COPY src/lib/ask/catalog.ts src/lib/ask/version.ts ./src/lib/ask/
COPY src/data/ask/facts.json ./src/data/ask/
USER node
CMD ["node", "services/ask/server.ts", "--container"]
