// The evaluator's model-free diagnostics run in a clean shell: the runtime
// settings are read only by the modes that call a model.
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const modelEnv = {
    ASK_MODEL_RUNTIME: 'ollama',
    ASK_GRANITE: 'local',
    ASK_GIT_SHA: SHA,
  };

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

  describe('report', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ask-eval-'));
    const reportOf = (extra: Record<string, string>, name: string) => {
      const file = join(dir, name);
      const run = evaluate(['--index', '--original', '--report', file], extra);
      expect(run.stderr).toBe('');
      return JSON.parse(readFileSync(file, 'utf8'));
    };

    it(
      'records the commit, the model alias and the deadline in a diagnostic run',
      () => {
        const report = reportOf(
          { ASK_GIT_SHA: SHA, ASK_SELECTOR_TIMEOUT_MS: '8000' },
          'experimental.json',
        );
        expect(report).toMatchObject({
          release: false,
          commit: SHA,
          modelAlias: 'none',
          selectorTimeoutMs: 8000,
        });
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'records the reviewed default deadline when none is set',
      () => {
        expect(
          reportOf({ ASK_GIT_SHA: SHA }, 'default.json').selectorTimeoutMs,
        ).toBe(6000);
      },
      SMOKE_TIMEOUT_MS,
    );

    it(
      'refuses a gateway whose /health names another commit',
      async () => {
        const server = createServer((_request, response) =>
          response.end(
            JSON.stringify({ gitSha: 'f'.repeat(40), modelAlias: 'none' }),
          ),
        );
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as AddressInfo;
        const url = 'http://127.0.0.1:' + port + '/api/ask/health';
        const mismatch = await evaluateAsync(
          ['--index', '--original', '--health-url', url],
          { ASK_GIT_SHA: SHA },
        );
        const match = await evaluateAsync(
          ['--index', '--original', '--health-url', url],
          {
            ASK_GIT_SHA: 'f'.repeat(40),
          },
        );
        server.close();
        expect(mismatch.failed).toBe(true);
        expect(mismatch.stderr).toMatch(/--health-url: commit differs/);
        expect(match.stderr).not.toMatch(/--health-url/);
      },
      SMOKE_TIMEOUT_MS,
    );

    it('cleans up', () => {
      rmSync(dir, { recursive: true, force: true });
    });
  });
});
