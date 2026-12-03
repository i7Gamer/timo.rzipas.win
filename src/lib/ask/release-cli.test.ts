// R1 and R2 through the real release CLI, with a disposable fake `docker` and a
// stub site that only answers 405: the evaluator phases run and fail, so every
// case ends in a non-success record, and what matters is which record and which
// Docker state changed. No real Compose project or container is ever touched.
import { spawn } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FakeDockerState } from './release-fake-docker.ts';

const RELEASE = fileURLToPath(
  new URL('../../../tests/ask/release.ts', import.meta.url),
);
const FAKE_DOCKER = fileURLToPath(
  new URL('./release-fake-docker.ts', import.meta.url),
);
const TIMEOUT_MS = 60_000;
const LOCALHOST = '127.0.0.1';
const METHOD_NOT_ALLOWED = 405;
const PROJECT = 'ask-release-test';
const OLD_GREEN = 'attempt-20200101T000000000Z-00000000';
const OLLAMA = 'a'.repeat(64);
const REPLACEMENT = 'b'.repeat(64);
/** The fake docker's call count after the parent has recorded the state. */
const CALLS_AFTER_RECORDING = 5;
const SERVICES = ['website', 'ask', 'ollama'];
const PHASE_TIMEOUT_ENV = 'ASK_RELEASE_PHASE_TIMEOUT_MS';
const HUNG_PHASE_LIFETIME_MS = 3_000;
const LEASE_DIR_ENV = 'ASK_RELEASE_LEASE_DIR';

let dir: string;
let site: Server;
let port: number;
/** A site that never answers: the evaluator child hangs on it. */
let hangSite = false;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'release-cli-'));
  hangSite = false;
  site = createServer((_request, response) => {
    if (hangSite) return;
    response.statusCode = METHOD_NOT_ALLOWED;
    response.end();
  });
  await new Promise<void>((resolve) => site.listen(0, LOCALHOST, resolve));
  port = (site.address() as AddressInfo).port;
});
afterEach(async () => {
  site.closeAllConnections();
  await new Promise((resolve) => site.close(resolve));
  rmSync(dir, { recursive: true });
});

const receiptPath = () => join(dir, 'receipt.json');
const statePath = () => join(dir, 'docker.json');
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const current = () => readJson(receiptPath());
const results = () =>
  readdirSync(dir).filter((name) => /^release-.*-receipt\.json$/.test(name));
const phaseReports = () =>
  readdirSync(dir).filter((name) => /-(gate|recovery)\.json$/.test(name));

function seedDocker(over: Partial<FakeDockerState> = {}) {
  const state: FakeDockerState = {
    project: PROJECT,
    publishedPort: port,
    services: SERVICES,
    containers: { ollama: { id: OLLAMA, paused: false } },
    calls: [],
    ...over,
  };
  writeFileSync(statePath(), JSON.stringify(state));
}
const docker = (): FakeDockerState => readJson(statePath());
const mutations = (state: FakeDockerState) =>
  state.calls.filter((call) => /\b(un)?pause\b/.test(call));

function release(
  args: string[],
  env: Record<string, string> = {},
  receipt = receiptPath(),
) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        [RELEASE, '--receipt', receipt, ...args],
        {
          env: {
            ...process.env,
            [LEASE_DIR_ENV]: join(dir, 'leases'),
            ASK_EVAL_DOCKER_SCRIPT: FAKE_DOCKER,
            FAKE_DOCKER_STATE: statePath(),
            ...env,
          },
        },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    },
  );
}
const full = (extra: string[] = []) => [
  '--candidate-sha',
  'abc',
  '--http',
  `http://${LOCALHOST}:${port}`,
  '--reset-compose-project',
  PROJECT,
  ...extra,
];
const seedGreen = () =>
  writeFileSync(
    receiptPath(),
    JSON.stringify({ attemptId: OLD_GREEN, releasable: true, blockers: [] }),
  );

describe('R2: every attempt leaves its own non-success or success record', () => {
  it.each([
    ['no candidate', ['--http', `http://${LOCALHOST}:1`], /--candidate-sha/],
    [
      'a rejected --routing',
      ['--candidate-sha', 'abc', '--routing'],
      /--routing/,
    ],
    [
      'a reserved flag',
      ['--candidate-sha', 'abc', '--gate'],
      /chooses the phases/,
    ],
    [
      'a project without an origin',
      ['--candidate-sha', 'abc', '--reset-compose-project', PROJECT],
      /needs --http/,
    ],
  ])(
    'an earlier green receipt does not survive %s',
    async (_name, args, message) => {
      seedGreen();
      const run = await release(args);
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(message);
      expect(current().releasable).toBe(false);
      expect(current().attemptId).not.toBe(OLD_GREEN);
      expect(current().blockers.join('\n')).toMatch(
        /was rejected before it ran/,
      );
      expect(results()).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  it(
    'a missing required proxy leaves the current verdict non-green',
    async () => {
      seedGreen();
      const keyFile = join(dir, 'key');
      writeFileSync(keyFile, 'test-key');
      const run = await release(['--candidate-sha', 'abc'], {
        ASK_MODEL_RUNTIME: 'llama-server',
        ASK_LLAMA_URL: 'http://192.0.2.55:8080',
        ASK_LLAMA_API_KEY_FILE: keyFile,
        ASK_LLAMA_MODEL_ALIAS: `qwen3-1.7b@sha256-${'c'.repeat(64)}`,
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/ASK_LLAMA_URL/);
      expect(current().releasable).toBe(false);
      expect(current().attemptId).not.toBe(OLD_GREEN);
    },
    TIMEOUT_MS,
  );

  it(
    'an attempt whose phases fail publishes a diagnostic of its own',
    async () => {
      seedGreen();
      seedDocker();
      const run = await release(full());
      expect(run.status).toBe(1);
      expect(current().releasable).toBe(false);
      expect(current().attemptId).not.toBe(OLD_GREEN);
      expect(readJson(join(dir, results()[0])).attemptId).toBe(
        current().attemptId,
      );
    },
    TIMEOUT_MS,
  );

  it(
    'two overlapping attempts leave the latest generation current and never a green',
    async () => {
      seedDocker();
      const [first, second] = await Promise.all([
        release(full()),
        release(full()),
      ]);
      expect([first.status, second.status]).toEqual([1, 1]);
      const own = results().map((name) => readJson(join(dir, name)));
      expect(own).toHaveLength(2);
      const newest = own.reduce((best, entry) =>
        entry.generation > best.generation ? entry : best,
      );
      expect(current().attemptId).toBe(newest.attemptId);
      expect(own.some((entry) => entry.releasable)).toBe(false);
      expect(
        readdirSync(dir).filter((name) => /\.tmp$|\.lock$/.test(name)),
      ).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'two receipt filenames for one stack: the earlier one reads the newer attempt, never green',
    async () => {
      seedDocker();
      const second = join(dir, 'second-name.json');
      await release(full());
      const firstAttempt = current().attemptId;
      writeFileSync(
        receiptPath(),
        JSON.stringify({
          attemptId: OLD_GREEN,
          releasable: true,
          blockers: [],
        }),
      );
      await release(full(), {}, second);
      expect(readJson(second).attemptId).not.toBe(firstAttempt);
      expect(current().attemptId).toBe(readJson(second).attemptId);
      expect(current().releasable).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'a hung phase child is ended at its lifetime and the attempt still publishes',
    async () => {
      seedDocker();
      hangSite = true;
      const run = await release(full(), {
        [PHASE_TIMEOUT_ENV]: String(HUNG_PHASE_LIFETIME_MS),
      });
      expect(run.status).toBe(1);
      expect(current().releasable).toBe(false);
      expect(current().blockers.join(' ')).toMatch(
        /phase exceeded its \d+ ms lifetime and was ended/,
      );
      expect(mutations(docker())).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

describe('R1: the release changes only Docker state it owns', () => {
  it(
    'a preflight failure before either phase leaves Docker alone and the verdict non-green',
    async () => {
      seedGreen();
      seedDocker({ down: true });
      const run = await release(full());
      expect(run.status).toBe(1);
      expect(phaseReports()).toEqual([]);
      expect(current().releasable).toBe(false);
      expect(current().blockers.join('\n')).toMatch(
        /could not record the Docker state/,
      );
      expect(mutations(docker())).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'the wrong project is refused: no phase runs and nothing is unpaused',
    async () => {
      seedDocker({
        publishedPort: port + 1,
        containers: { ollama: { id: OLLAMA, paused: true } },
      });
      const run = await release(full());
      expect(run.status).toBe(1);
      expect(phaseReports()).toEqual([]);
      expect(current().blockers.join('\n')).toMatch(/does not publish/);
      expect(mutations(docker())).toEqual([]);
      expect(docker().containers.ollama.paused).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'an operator-paused service is still paused afterwards',
    async () => {
      seedDocker({ containers: { ollama: { id: OLLAMA, paused: true } } });
      const run = await release(full());
      expect(run.status).toBe(1);
      expect(mutations(docker())).toEqual([]);
      expect(docker().containers.ollama.paused).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'a pause this release did not issue (even mid-run) is left alone and reported',
    async () => {
      seedDocker({
        mutation: {
          at: CALLS_AFTER_RECORDING,
          containers: { ollama: { id: OLLAMA, paused: true } },
        },
      });
      const run = await release(full());
      expect(run.status).toBe(1);
      expect(docker().containers.ollama.paused).toBe(true);
      expect(mutations(docker())).toEqual([]);
      expect(current().cleanup.restored).toEqual([]);
      expect(current().blockers.join(' ')).toMatch(
        /did not pause it; left alone/,
      );
    },
    TIMEOUT_MS,
  );

  it(
    'a replaced container is left alone and reported',
    async () => {
      seedDocker({
        mutation: {
          at: CALLS_AFTER_RECORDING,
          containers: { ollama: { id: REPLACEMENT, paused: true } },
        },
      });
      const run = await release(full());
      expect(run.status).toBe(1);
      expect(mutations(docker())).toEqual([]);
      expect(docker().containers.ollama.paused).toBe(true);
      expect(current().blockers.join('\n')).toMatch(/ollama was replaced/);
    },
    TIMEOUT_MS,
  );

  it(
    'a remote-model proxy run never unpauses a local Ollama',
    async () => {
      seedDocker({ containers: { ollama: { id: OLLAMA, paused: true } } });
      const run = await release(
        full(['--recovery-proxy', 'http://127.0.0.1:1']),
      );
      expect(run.status).toBe(1);
      expect(mutations(docker())).toEqual([]);
      expect(docker().containers.ollama.paused).toBe(true);
    },
    TIMEOUT_MS,
  );
});
