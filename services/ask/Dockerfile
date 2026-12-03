FROM node:24-alpine
# The revision lives in the image itself (read back by `docker image inspect`
# for the release receipt); pass --build-arg GIT_REVISION=<full commit SHA>.
ARG GIT_REVISION=""
LABEL org.opencontainers.image.revision=$GIT_REVISION
WORKDIR /app
COPY package.json ./
COPY services/ask/base-url.ts services/ask/granite.ts services/ask/llama.ts services/ask/local-profile.ts services/ask/ollama.ts services/ask/selection.ts services/ask/server.ts ./services/ask/
COPY src/lib/ask/career.ts src/lib/ask/catalog.ts src/lib/ask/evidence-rule.ts src/lib/ask/history.ts src/lib/ask/list-ordinal.ts src/lib/ask/local-pets.ts \
     src/lib/ask/project-context.ts src/lib/ask/recorded-details.ts src/lib/ask/requested-attribute.ts src/lib/ask/reviewed-questions.ts src/lib/ask/spelling.ts src/lib/ask/subjects.ts src/lib/ask/topics.ts src/lib/ask/version.ts \
     ./src/lib/ask/
COPY src/data/ask/facts.json ./src/data/ask/
USER node
CMD ["node", "services/ask/server.ts", "--container"]
