import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RELEASE_SELECTOR_TIMEOUT_MS } from '../../../services/ask/selector-timeout';
import { parseRankPort } from '../../../services/ask/ranker-url';
import { chooseEvaluatorRanker } from '../../../tests/ask/ranker-source';

const README = readFileSync('services/ask/README.md', 'utf8');
const COMPOSE = readFileSync('deploy/docker-compose.ask.yml', 'utf8');
const REMOTE = readFileSync('deploy/docker-compose.ask-remote.yml', 'utf8');
const PUBLIC = readFileSync(
  'deploy/docker-compose.ask-public.example.yml',
  'utf8',
);
const PROVENANCE = readFileSync(
  'deploy/docker-compose.ask.provenance.yml',
  'utf8',
);
const DOCKERFILE = readFileSync('services/ask/Dockerfile.eval', 'utf8');
const GITIGNORE = readFileSync('.gitignore', 'utf8');
const STEP = /^3\. Run the release evaluation.*$/m;
const COMMAND = /`((?:ASK_\w+=\S+ )*node tests\/ask\/evaluate\.ts[^`]*)`/g;
const PLACEHOLDER_PORT = 4535;
const RANKER_ORIGIN = 'http://ask-ranker:4515';
const REPORT_NAME = 'release.json';

const STEP_TEXT = README.match(STEP)?.[0] ?? '';
const stepCommands = [...(README.match(STEP)?.[0] ?? '').matchAll(COMMAND)].map(
  (match) => match[1]!,
);

/** The text of one top-level compose service, up to the next one. */
function service(name: string, file = COMPOSE) {
  const start = file.search(new RegExp(`^  ${name}:`, 'm'));
  if (start < 0) throw new Error(`no service ${name}`);
  const rest = file.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:|^\S/m);
  return next < 0 ? rest : rest.slice(0, next);
}

const evalService = service('ask-eval');
const flagsOf = (text: string) =>
  [...text.matchAll(/^ {6}- (\S+)$/gm)].map((match) => match[1]!);
const composeFlags = flagsOf(
  evalService.slice(
    evalService.indexOf('command:'),
    evalService.indexOf('environment:'),
  ),
);
const readmeBlock = /```powershell\n([\s\S]*?)```/.exec(
  README.slice(README.indexOf('To score through the containerised stack')),
)?.[1];

const make = { http: () => 'http', local: () => 'local' } as never;

describe('release checklist step 3, native ranker', () => {
  it('gives one native command with --release', () => {
    expect(stepCommands).toHaveLength(1);
    expect(stepCommands[0]).toContain('--release');
    expect(stepCommands[0]).toContain('ASK_GRANITE=local');
  });

  it('is accepted by the ranker choice and uses the loopback worker', () => {
    expect(
      chooseEvaluatorRanker(
        { url: undefined, graniteLocal: true, rankPort: PLACEHOLDER_PORT },
        make,
      ),
    ).toBe('local');
    expect(stepCommands[0]).toContain('--rank-port');
  });

  it('starts the gateway on the same ranker port the evaluator scores with', () => {
    expect(stepCommands[0]).toContain(`--rank-port ${PLACEHOLDER_PORT}`);
    expect(STEP_TEXT).toContain(
      `ASK_GRANITE=local ASK_RANK_PORT=${PLACEHOLDER_PORT}`,
    );
    expect(parseRankPort(String(PLACEHOLDER_PORT), 'ASK_RANK_PORT')).toBe(
      PLACEHOLDER_PORT,
    );
  });

  it('names the gateway to check and the build it runs', () => {
    expect(stepCommands[0]).toMatch(
      /--health-url http:\/\/127\.0\.0\.1:4523\/api\/ask\/health/,
    );
    expect(stepCommands[0]).toContain('ASK_GIT_SHA=<full-sha>');
  });

  it('the old combined form would have been refused', () => {
    expect(() =>
      chooseEvaluatorRanker({
        url: RANKER_ORIGIN,
        graniteLocal: false,
        rankPort: PLACEHOLDER_PORT,
      }),
    ).toThrow(/cannot be combined/);
  });
});

describe('ask-eval compose service, container stack', () => {
  it('is opt-in and not started by the plain smoke stack', () => {
    expect(evalService).toMatch(/profiles: \[eval\]/);
  });

  it('runs --release with the service URL and no --rank-port', () => {
    expect(composeFlags).toContain('--release');
    expect(composeFlags.join(' ')).toContain('--profile container');
    expect(composeFlags).not.toContain('--rank-port');
    expect(evalService).toMatch(
      /ASK_RANKER_URL: \$\{ASK_RANKER_URL:-http:\/\/ask-ranker:4515\}/,
    );
    expect(
      chooseEvaluatorRanker(
        { url: RANKER_ORIGIN, graniteLocal: false, rankPort: undefined },
        make,
      ),
    ).toBe('http');
  });

  it('defaults to the release selector deadline', () => {
    expect(evalService).toContain(
      `ASK_SELECTOR_TIMEOUT_MS: \${ASK_SELECTOR_TIMEOUT_MS:-${RELEASE_SELECTOR_TIMEOUT_MS}}`,
    );
  });

  it('checks the running gateway through /health', () => {
    expect(composeFlags).toContain('--health-url');
    expect(composeFlags.some((flag) => /\/api\/ask\/health$/.test(flag))).toBe(
      true,
    );
  });

  it('keeps the root read-only, with one writable results bind and no checkout', () => {
    expect(evalService).toMatch(/^ {4}read_only: true$/m);
    const binds = evalService.split(/\n {6}- type: bind\n/).slice(1);
    expect(binds).toHaveLength(1);
    const [results] = binds as [string];
    expect(results).toMatch(/target: \/results\n/);
    expect(results).not.toMatch(/read_only/);
    expect(results).toMatch(/\$\{ASK_EVAL_RESULTS_DIR:-\.\/eval-results\}/);
    expect(evalService).not.toMatch(/\/repo/);
  });

  it('builds from the pinned export with the gateway revision', () => {
    expect(evalService).toMatch(
      /context: \$\{ASK_EVAL_CONTEXT:-\.\/eval-context\}/,
    );
    expect(evalService).toContain('dockerfile: services/ask/Dockerfile.eval');
    expect(evalService).toContain('GIT_REVISION: ${GIT_REVISION:-}');
    expect(PROVENANCE).toMatch(
      /ask-eval:[\s\S]*GIT_REVISION: \$\{GIT_REVISION:\?/,
    );
  });

  it('shares the packaged Ollama and says so as its runtime', () => {
    expect(evalService).toContain('network_mode: service:ollama');
    expect(evalService).toContain('ASK_MODEL_RUNTIME: ollama');
    expect(evalService).toContain('http://127.0.0.1:4513/api/ask/health');
  });

  it('is the only service that mounts the results directory', () => {
    const others = COMPOSE.replace(evalService, '')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(others).not.toMatch(/\/results|ASK_EVAL_RESULTS_DIR/);
  });

  it('writes the report into the results mount, and the host ignores it', () => {
    const report = composeFlags[composeFlags.indexOf('--report') + 1];
    expect(report).toBe(`/results/${REPORT_NAME}`);
    expect(GITIGNORE).toMatch(/^deploy\/eval-results\/$/m);
  });
});

describe('release checklist, container command', () => {
  it('runs the one-off with the eval profile', () => {
    expect(readmeBlock).toMatch(
      /docker compose -f deploy\/docker-compose\.ask\.yml .*--profile eval run --rm --no-deps ask-eval/,
    );
  });

  it('exports one commit as the build context and stamps the same revision', () => {
    expect(readmeBlock).toContain(
      'node tests/ask/eval-manifest.ts export $rev deploy/eval-context',
    );
    expect(readmeBlock).not.toContain('git archive');
    expect(readmeBlock).toContain('$env:GIT_REVISION = $rev');
    expect(readmeBlock).toContain('$env:ASK_EVAL_CONTEXT');
    expect(readmeBlock).toContain('docker-compose.ask.provenance.yml');
  });

  it('refuses a dirty tree', () => {
    expect(readmeBlock).toContain('git status --porcelain');
    expect(readmeBlock).toContain('dirty working tree');
  });

  it('checks the exit status and that the report was written', () => {
    expect(readmeBlock).toMatch(/\$LASTEXITCODE -ne 0\) \{ throw/);
    expect(readmeBlock).toContain(
      `Test-Path deploy/eval-results/${REPORT_NAME}`,
    );
  });

  it('removes a stale report first', () => {
    const lines = readmeBlock!.split('\n');
    const remove = lines.findIndex((line) => line.startsWith('Remove-Item'));
    const run = lines.findIndex((line) => line.startsWith('docker compose'));
    expect(remove).toBeGreaterThanOrEqual(0);
    expect(remove).toBeLessThan(run);
  });

  it('does not combine --rank-port with the container URL anywhere', () => {
    expect(readmeBlock).not.toContain('--rank-port');
  });
});

describe('ask-eval in the remote and public layouts', () => {
  const remote = service('ask-eval', REMOTE);
  const remoteAsk = service('ask', REMOTE);
  const publicEval = service('ask-eval', PUBLIC);
  const publicAsk = service('ask', PUBLIC);
  const setting = (text: string, name: string) =>
    new RegExp(`^ +${name}: (.+)$`, 'm').exec(text)?.[1];

  it('leaves the Ollama namespace and joins the gateway networks', () => {
    expect(remote).toContain('network_mode: !reset null');
    for (const network of ['inference', 'remote-model']) {
      expect(remote).toContain(`- ${network}`);
      expect(remoteAsk).toMatch(new RegExp(`^ +${network}:`, 'm'));
    }
  });

  it('checks the gateway service, not loopback', () => {
    expect(remote).toContain('http://ask:4513/api/ask/health');
    expect(remote).toMatch(/- --profile\n\s+- container/);
    expect(remote).not.toContain('127.0.0.1');
  });

  it.each([
    ['ASK_MODEL_RUNTIME'],
    ['ASK_LLAMA_URL'],
    ['ASK_LLAMA_MODEL_ALIAS'],
    ['ASK_LLAMA_API_KEY_FILE'],
  ])('the remote evaluator and gateway agree on %s', (name) => {
    const evaluator = setting(remote, name);
    expect(evaluator).toBeDefined();
    expect(evaluator).toBe(setting(remoteAsk, name));
  });

  it('reads the same key file read-only and holds no key itself', () => {
    expect(remote).toMatch(
      /target: \/run\/secrets\/llama-key\n {8}read_only: true/,
    );
    expect(remote).not.toMatch(/ASK_LLAMA_API_KEY: /);
  });

  it.each([
    ['ASK_MODEL_RUNTIME'],
    ['ASK_LLAMA_URL'],
    ['ASK_LLAMA_MODEL_ALIAS'],
    ['ASK_RANKER_URL'],
  ])('the public evaluator and gateway agree on %s', (name) => {
    const evaluator = setting(publicEval, name);
    expect(evaluator).toBeDefined();
    expect(evaluator).toBe(setting(publicAsk, name));
  });

  it('requires the revision to be set and uses a placeholder address', () => {
    expect(publicEval).toContain('GIT_REVISION: ${GIT_REVISION:?');
    expect(PUBLIC + REMOTE + COMPOSE).not.toMatch(
      /\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+(?:\.\d+)?\b/,
    );
  });
});

describe('Dockerfile.eval', () => {
  it('refuses an unset or malformed revision before building', () => {
    expect(DOCKERFILE).toMatch(/ARG GIT_REVISION=""/);
    expect(DOCKERFILE).toMatch(/-eq 40/);
    expect(DOCKERFILE).toContain("'[^0-9a-f]'");
  });

  it('stamps the image, copies only the evaluator inputs and runs unprivileged', () => {
    expect(DOCKERFILE).toContain('ENV ASK_GIT_SHA=$GIT_REVISION');
    const copies = [...DOCKERFILE.matchAll(/^COPY (\S+)/gm)].map((m) => m[1]);
    expect(copies).toEqual([
      'package.json',
      'services/ask',
      'src',
      'tests/ask',
    ]);
    expect(DOCKERFILE).toMatch(/^USER node$/m);
  });

  it('copies the source manifest and fails the build when it does not match', () => {
    expect(DOCKERFILE).toContain('COPY package.json .eval-manifest.json ./');
    expect(DOCKERFILE).toMatch(
      /^RUN node tests\/ask\/eval-manifest\.ts verify \/app "\$GIT_REVISION"$/m,
    );
    expect(DOCKERFILE.indexOf('eval-manifest.ts verify')).toBeLessThan(
      DOCKERFILE.indexOf('USER node'),
    );
    expect(DOCKERFILE).toContain(
      'ENTRYPOINT ["node", "tests/ask/evaluate.ts"]',
    );
  });
});
