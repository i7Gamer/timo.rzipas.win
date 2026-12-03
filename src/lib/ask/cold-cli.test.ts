// R1 exit test: the real evaluator CLI (`node tests/ask/evaluate.ts
// --cold-only`) against a fake Compose, a fake llama-server listener, a probe
// and a restart hook, with the real (fractional) performance clock. One
// post-ready request and one cold request on success; nothing past the failed
// restart otherwise. No Docker, no real model, loopback only.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { profileByName } from '../../../tests/ask/llama-server.ts';
import type { FakeInstance, FakeStackState } from './cold-fake-stack.ts';

const EVALUATE = fileURLToPath(
  new URL('../../../tests/ask/evaluate.ts', import.meta.url),
);
const FAKE_STACK = fileURLToPath(
  new URL('./cold-fake-stack.ts', import.meta.url),
);
const TEST_TIMEOUT_MS = 90_000;
const LOOPBACK = '127.0.0.1';
const PROJECT = 'ask-cold-test';
const KEY = 'fake-llama-key-0123456789';
const METHOD_NOT_ALLOWED = 405;
const OK = 200;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;
const SPENT_READY_BUDGET_MS = 400;
const NEVER_READY_BUDGET_MS = 2_500;
const SLOW_RESTART_MS = 2_000;
const OTHER_DIGEST = 'e'.repeat(64);
const MEASUREMENT_LINE = /^cold measurement (.*)$/m;
const PROFILE = profileByName('qwen3-1.7b');
const OLD: FakeInstance = {
  pid: 100,
  startTime: '2026-01-01T00:00:00Z',
  ggufSha256: PROFILE.ggufSha256,
  templateSha256: PROFILE.templateSha256,
};
const NEW: FakeInstance = {
  ...OLD,
  pid: 200,
  startTime: '2026-01-01T00:05:00Z',
};

let dir: string;
let site: Server;
let llama: Server;
let posts: number;
let sitePort: number;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cold-cli-'));
  writeFileSync(join(dir, 'key'), KEY);
  posts = 0;
  site = createServer((request, response) => {
    request.resume();
    if (request.method === 'POST') posts += 1;
    response.statusCode = request.method === 'POST' ? OK : METHOD_NOT_ALLOWED;
    response.setHeader('content-type', 'application/json');
    response.end('{}');
  });
  llama = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      response.statusCode = UNAUTHORIZED;
      return void response.end();
    }
    const bodies: Record<string, unknown> = {
      '/health': { status: 'ok' },
      '/v1/models': { data: [{ id: PROFILE.alias }] },
      '/props': {
        model_alias: PROFILE.alias,
        total_slots: PROFILE.parallelSlots,
        default_generation_settings: { n_ctx: PROFILE.contextTokens },
      },
    };
    const body = bodies[request.url ?? ''];
    response.statusCode = body ? OK : NOT_FOUND;
    response.end(JSON.stringify(body ?? null));
  });
  for (const server of [site, llama])
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  sitePort = (site.address() as AddressInfo).port;
});
afterEach(async () => {
  for (const server of [site, llama])
    await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true });
});

type Variant = {
  afterRestart: FakeInstance | null;
  restartMs?: number;
  readyBudgetMs?: number;
};

/** Runs the CLI once; returns its parsed cold measurement and the fakes' log. */
async function runCold({
  afterRestart,
  restartMs = 0,
  readyBudgetMs,
}: Variant) {
  const llamaPort = (llama.address() as AddressInfo).port;
  const origin = `http://${LOOPBACK}:${sitePort}`;
  const state: FakeStackState = {
    project: PROJECT,
    sitePort,
    askEnv: [
      'ASK_MODEL_RUNTIME=llama-server',
      `ASK_LLAMA_URL=http://${LOOPBACK}:${llamaPort}`,
      `ASK_LLAMA_MODEL_ALIAS=${PROFILE.alias}`,
      'ASK_LLAMA_API_KEY_FILE=/run/secrets/llama-key',
      'ASK_WARMUP=off',
    ],
    instance: OLD,
    afterRestart,
    restartMs,
    calls: [],
  };
  const statePath = join(dir, 'state.json');
  writeFileSync(statePath, JSON.stringify(state));
  const child = spawn(
    process.execPath,
    [
      EVALUATE,
      '--http',
      origin,
      '--cold-only',
      '--reset-compose-project',
      PROJECT,
      '--cold-restart-command',
      process.execPath,
      '--cold-restart-arg',
      FAKE_STACK,
      '--cold-restart-arg',
      'restart',
      '--instance-probe-command',
      process.execPath,
      '--instance-probe-arg',
      FAKE_STACK,
      '--instance-probe-arg',
      'probe',
    ],
    {
      env: {
        ...process.env,
        ASK_MODEL_RUNTIME: 'llama-server',
        ASK_LLAMA_URL: `http://${LOOPBACK}:${llamaPort}`,
        ASK_LLAMA_MODEL_ALIAS: PROFILE.alias,
        ASK_LLAMA_API_KEY_FILE: join(dir, 'key'),
        ASK_EVAL_DOCKER_SCRIPT: FAKE_STACK,
        FAKE_STACK_STATE: statePath,
        ...(readyBudgetMs
          ? { ASK_EVAL_COLD_READY_TIMEOUT_MS: String(readyBudgetMs) }
          : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const code = await new Promise<number | null>((resolve) =>
    child.on('close', resolve),
  );
  const line = MEASUREMENT_LINE.exec(stdout)?.[1];
  if (!line)
    throw new Error(`no cold measurement (exit ${code}): ${stderr}\n${stdout}`);
  const after = JSON.parse(readFileSync(statePath, 'utf8')) as FakeStackState;
  return {
    code,
    measurement: JSON.parse(line) as Record<string, unknown>,
    calls: after.calls,
    stderr,
  };
}

describe('the cold path through the real CLI', () => {
  it(
    'measures one post-ready and one cold request on a new, reviewed process',
    async () => {
      const run = await runCold({ afterRestart: NEW });
      expect(run.stderr).not.toMatch(/RangeError|TypeError/);
      expect(run.measurement.error).toBeUndefined();
      expect(run.measurement.residency).toBe('unloaded');
      expect(Number.isInteger(run.measurement.runtimeRestartToReadyMs)).toBe(
        true,
      );
      expect(run.measurement.instance).toEqual({ before: OLD, after: NEW });
      expect(posts).toBe(2);
      expect(
        run.calls.filter((call) => call.startsWith('restart')),
      ).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rejects an expired budget and makes no cold request',
    async () => {
      const run = await runCold({
        afterRestart: NEW,
        restartMs: SLOW_RESTART_MS,
        readyBudgetMs: SPENT_READY_BUDGET_MS,
      });
      expect(run.measurement.error).toMatch(/budget/);
      expect(run.measurement.residency).toBe('unknown');
      expect(posts).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rejects a restart that left the same process running',
    async () => {
      const run = await runCold({
        afterRestart: null,
        readyBudgetMs: NEVER_READY_BUDGET_MS,
      });
      expect(run.measurement.error).toMatch(/not a new process instance/);
      expect(run.measurement.residency).toBe('unknown');
      expect(posts).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    ['weights', { ...NEW, ggufSha256: OTHER_DIGEST }],
    ['template', { ...NEW, templateSha256: OTHER_DIGEST }],
  ])(
    'rejects a new process with the wrong %s digest',
    async (name, wrong) => {
      const run = await runCold({ afterRestart: wrong });
      expect(run.measurement.error).toMatch(new RegExp(name));
      expect(run.measurement.residency).toBe('unknown');
      expect(posts).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );
});
