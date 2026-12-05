FROM node:24-alpine
# The revision lives in the image (label) and in GET /api/ask/health; pass
# --build-arg GIT_REVISION=<full commit SHA>.
ARG GIT_REVISION=""
LABEL org.opencontainers.image.revision=$GIT_REVISION
ENV ASK_GIT_SHA=$GIT_REVISION
WORKDIR /app
COPY package.json ./
COPY services/ask/base-url.ts services/ask/granite.ts services/ask/health.ts services/ask/llama.ts services/ask/local-profile.ts services/ask/ollama.ts services/ask/ranker-check.ts services/ask/ranker-url.ts services/ask/selection.ts services/ask/selector-timeout.ts services/ask/server.ts ./services/ask/
COPY src/lib/ask/career.ts src/lib/ask/catalog.ts src/lib/ask/conditions.ts src/lib/ask/evidence-rule.ts src/lib/ask/history.ts src/lib/ask/list-ordinal.ts src/lib/ask/local-pets.ts src/lib/ask/metrics.ts \
     src/lib/ask/project-context.ts src/lib/ask/provider-role.ts src/lib/ask/recorded-details.ts src/lib/ask/requested-attribute.ts src/lib/ask/reviewed-questions.ts src/lib/ask/spelling.ts src/lib/ask/subjects.ts src/lib/ask/technology-lexicon.ts src/lib/ask/topics.ts src/lib/ask/turn-subject.ts src/lib/ask/version.ts \
     ./src/lib/ask/
COPY src/data/ask/facts.json ./src/data/ask/
USER node
CMD ["node", "services/ask/server.ts", "--container"]
