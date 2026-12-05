import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RELEASE_SELECTOR_TIMEOUT_MS } from '../../../services/ask/selector-timeout';
import { chooseEvaluatorRanker } from '../../../tests/ask/ranker-source';

const README = readFileSync('services/ask/README.md', 'utf8');
const COMPOSE = readFileSync('deploy/docker-compose.ask.yml', 'utf8');
const GITIGNORE = readFileSync('.gitignore', 'utf8');
const STEP = /^3\. Run the release evaluation.*$/m;
const COMMAND = /`((?:ASK_\w+=\S+ )?node tests\/ask\/evaluate\.ts[^`]*)`/g;
const PLACEHOLDER_PORT = 4535;
const RANKER_ORIGIN = 'http://ask-ranker:4515';
const REPORT_NAME = 'release.json';

const stepCommands = [...(README.match(STEP)?.[0] ?? '').matchAll(COMMAND)].map(
  (match) => match[1]!,
);

/** The text of one top-level compose service, up to the next one. */
function service(name: string) {
  const start = COMPOSE.search(new RegExp(`^  ${name}:`, 'm'));
  if (start < 0) throw new Error(`no service ${name}`);
  const rest = COMPOSE.slice(start + 1);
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
  README.slice(README.indexOf('To score through the containerised ranker')),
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

  it('keeps the root and the checkout read-only, with one writable results bind', () => {
    expect(evalService).toMatch(/^ {4}read_only: true$/m);
    const binds = evalService.split(/\n {6}- type: bind\n/).slice(1);
    expect(binds).toHaveLength(2);
    const [repo, results] = binds as [string, string];
    expect(repo).toMatch(/target: \/repo\n {8}read_only: true/);
    expect(results).toMatch(/target: \/results\n/);
    expect(results).not.toMatch(/read_only/);
    expect(results).toMatch(/\$\{ASK_EVAL_RESULTS_DIR:-\.\/eval-results\}/);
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
