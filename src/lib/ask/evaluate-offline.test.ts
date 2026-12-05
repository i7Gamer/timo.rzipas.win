// The evaluator's model-free diagnostics run in a clean shell: the runtime
// settings are read only by the modes that call a model.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { corpusVersion } from './version';
import { describe, expect, it } from 'vitest';

const SMOKE_TIMEOUT_MS = 60_000;
const run = promisify(execFile);
const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(ASK_|OLLAMA_)/.test(name),
    ),
  );
/** The evaluator without blocking this process, so a local server can answer it. */
const evaluateAsync = (flags: string[], extra: Record<string, string>) =>
  run(process.execPath, ['tests/ask/evaluate.ts', ...flags], {
    env: { ...cleanEnv(), ...extra },
    timeout: SMOKE_TIMEOUT_MS,
  }).then(
    ({ stderr }) => ({ failed: false, stderr }),
    (error: { stderr: string }) => ({ failed: true, stderr: error.stderr }),
  );
const evaluate = (flags: string[], extra: Record<string, string> = {}) => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(ASK_|OLLAMA_)/.test(name),
    ),
  );
  return spawnSync(process.execPath, ['tests/ask/evaluate.ts', ...flags], {
    encoding: 'utf8',
    env: { ...env, ...extra },
    timeout: SMOKE_TIMEOUT_MS,
  });
};

describe('evaluator in a clean environment', () => {
  it(
    'scores --index --original with no runtime variable and says it is a diagnostic',
    () => {
      const run = evaluate(['--index', '--original']);
      expect(run.stderr).not.toMatch(/ASK_LLAMA_URL|ASK_MODEL_RUNTIME/);
      expect(run.stdout).toMatch(/^index approved /m);
      expect(run.stdout).toMatch(/DIAGNOSTIC run, not a release certification/);
      expect(run.stdout).not.toMatch(/thresholds passed/);
    },
    SMOKE_TIMEOUT_MS,
  );

  it(
    'still requires the runtime settings for a model-backed mode',
    () => {
      const run = evaluate(['--lexical', '--original']);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(
        /ASK_LLAMA_URL is required for ASK_MODEL_RUNTIME=llama-server/,
      );
    },
    SMOKE_TIMEOUT_MS,
  );
});

describe('evaluator selector deadline and run identity', () => {
  const SHA = 'b4e1db7a1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f';
  const HEAD = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const RELEASE_MS = 6000;
  const EXPERIMENT_MS = 8000;
  const HEALTH_PATH = '/api/ask/health';
  const modelEnv = { ASK_MODEL_RUNTIME: 'ollama', ASK_GRANITE: 'local' };

  it('refuses an invalid deadline the gateway would refuse', () => {
    const run = evaluate(['--release'], {
      ...modelEnv,
      ASK_SELECTOR_TIMEOUT_MS: '6500',
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/ASK_SELECTOR_TIMEOUT_MS must be 6000 or 8000/);
  });

  it('refuses --release under the experimental deadline', () => {
    const run = evaluate(['--release'], {
      ...modelEnv,
      ASK_SELECTOR_TIMEOUT_MS: '8000',
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/--release needs the 6000 ms selector deadline/);
  });

  it('refuses --release without --health-url: development-only', () => {
    const run = evaluate(['--release'], modelEnv);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(
      /--release needs --health-url.*development-only/,
    );
  });

  it('refuses --release when the image stamp contradicts the checkout', () => {
    const run = evaluate(['--release'], { ...modelEnv, ASK_GIT_SHA: SHA });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/stamp, checkout and source manifest disagree/);
  });

  describe('report and gateway health', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ask-eval-'));
    const reportOf = (extra: Record<string, string>, name: string) => {
      const file = join(dir, name);
      const run = evaluate(['--index', '--original', '--report', file], extra);
      expect(run.stderr).toBe('');
      return JSON.parse(readFileSync(file, 'utf8'));
    };
    /** What an --index run expects of a gateway: no model, no ranker. */
    const matching = {
      gitSha: HEAD,
      modelRuntime: 'none',
      modelAlias: 'none',
      corpusVersion,
      selectorTimeoutMs: RELEASE_MS,
      profile: 'native',
      ranker: 'none',
      rankerAddress: 'none',
    };
    const against = async (health: object) => {
      const server = createServer((_request, response) =>
        response.end(JSON.stringify(health)),
      );
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      const result = await evaluateAsync(
        [
          '--index',
          '--original',
          '--health-url',
          'http://127.0.0.1:' + port + HEALTH_PATH,
        ],
        {},
      );
      server.close();
      return result;
    };

    it(
      'records the identity, the deadline and the health check in a diagnostic run',
      () => {
        const report = reportOf(
          { ASK_SELECTOR_TIMEOUT_MS: '8000' },
          'experimental.json',
        );
        expect(report).toMatchObject({
          release: false,
          commit: HEAD,
          modelRuntime: 'none',
          modelAlias: 'none',
          corpusVersion,
          selectorTimeoutMs: EXPERIMENT_MS,
          profile: 'native',
          ranker: 'none',
          rankerAddress: 'none',
          healthChecked: false,
        });
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'takes the profile from --profile, not from the ranker URL',
      () => {
        expect(
          reportOf(
            { ASK_RANKER_URL: 'http://ask-ranker:4515' },
            'native-http.json',
          ),
        ).toMatchObject({ profile: 'native' });
        const file = join(dir, 'container.json');
        const run = evaluate(
          ['--index', '--original', '--profile', 'container', '--report', file],
          {},
        );
        expect(run.stderr).toBe('');
        expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
          profile: 'container',
        });
      },
      SMOKE_TIMEOUT_MS,
    );

    it('refuses an unknown --profile', () => {
      const run = evaluate(['--index', '--profile', 'docker']);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/--profile must be native or container/);
    });

    it('refuses a --rank-port that is not a port', () => {
      const run = evaluate(['--index', '--rank-port', '70000']);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/--rank-port must be a TCP port/);
    });

    it(
      'refuses a gateway whose profile or ranker address differs',
      async () => {
        const profile = await against({ ...matching, profile: 'container' });
        expect(profile.stderr).toMatch(/--health-url: profile differs/);
        const address = await against({
          ...matching,
          rankerAddress: 'http://127.0.0.1:4515',
        });
        expect(address.stderr).toMatch(
          /--health-url: ranker address differs: run none/,
        );
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'records the reviewed default deadline when none is set',
      () => {
        expect(reportOf({}, 'default.json').selectorTimeoutMs).toBe(RELEASE_MS);
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'accepts a gateway whose /health matches exactly',
      async () => {
        const run = await against(matching);
        expect(run.stderr).not.toMatch(/--health-url/);
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'refuses a gateway configured with 8,000 ms against a 6,000 ms run',
      async () => {
        const run = await against({
          ...matching,
          selectorTimeoutMs: EXPERIMENT_MS,
        });
        expect(run.failed).toBe(true);
        expect(run.stderr).toMatch(
          /--health-url: selector deadline differs: run 6000, gateway 8000/,
        );
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'refuses a gateway whose /health names another commit or lacks fields',
      async () => {
        const other = await against({ ...matching, gitSha: 'f'.repeat(40) });
        expect(other.failed).toBe(true);
        expect(other.stderr).toMatch(/--health-url: commit differs/);
        const old = await against({ gitSha: HEAD, modelAlias: 'none' });
        expect(old.failed).toBe(true);
        expect(old.stderr).toMatch(/lacks or mistypes/);
      },
      SMOKE_TIMEOUT_MS,
    );

    it('cleans up', () => {
      rmSync(dir, { recursive: true, force: true });
    });
  });
});
