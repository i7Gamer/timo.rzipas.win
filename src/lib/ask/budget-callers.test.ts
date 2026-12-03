// R1: every process and HTTP call gets a positive whole-millisecond timeout,
// and a spent budget is refused rather than turned into "no timeout".
import type { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  profileByName,
  restartAndWait,
  llamaApi,
  runInstanceProbe,
  runRestartCommand,
} from '../../../tests/ask/llama-server.ts';
import { callOllama } from '../../../tests/ask/remote-ollama.ts';
import {
  browserIdentity,
  browserRequest,
} from '../../../tests/ask/transport.ts';
import { COLD_EXPECTED, type RecoverySample } from '../../../tests/ask/gate.ts';
import { runRecovery } from '../../../tests/ask/recovery.ts';

const FRACTIONAL_MS = 119_999.99301899999;
const WHOLE_MS = 119_999;
const SPENT_MS = 0.4;
const LOOPBACK = '127.0.0.1';
const KEY = 'fake-key-0123456789';
const PID = 4242;
const START = '2026-01-01T00:00:00Z';
const OK = 200;
const FRACTIONAL_REQUEST_MS = 4_000.75;
const POLL_MS = 100;
const RECOVERY_TIMEOUT_MS = 1_000;
const NEARLY_SPENT_STEP_MS = RECOVERY_TIMEOUT_MS - 0.5;

type Capture = { timeout?: number };
/** An execFile stand-in that records the options and answers like a probe. */
function fakeExec(capture: Capture, stdout = '') {
  const impl = vi.fn((_file, _args, options, callback) => {
    capture.timeout = (options as { timeout?: number }).timeout;
    callback(null, stdout, '');
    return {} as ReturnType<typeof execFile>;
  });
  return impl as unknown as typeof execFile & typeof impl;
}

describe('process runners', () => {
  it('hand execFile a whole positive timeout for a fractional budget', async () => {
    const capture: Capture = {};
    await runRestartCommand({
      file: 'x',
      args: [],
      timeoutMs: FRACTIONAL_MS,
      execFileImpl: fakeExec(capture),
    });
    expect(capture.timeout).toBe(WHOLE_MS);
    const probeCapture: Capture = {};
    await runInstanceProbe({
      file: 'x',
      args: [],
      timeoutMs: FRACTIONAL_MS,
      execFileImpl: fakeExec(
        probeCapture,
        JSON.stringify({ pid: PID, startTime: START }),
      ),
    });
    expect(probeCapture.timeout).toBe(WHOLE_MS);
  });

  it.each([0, SPENT_MS, -1, Number.NaN])(
    'never run a command with the spent budget %s',
    async (budget) => {
      const restart = fakeExec({});
      await expect(
        runRestartCommand({
          file: 'x',
          args: [],
          timeoutMs: budget,
          execFileImpl: restart,
        }),
      ).rejects.toThrow(/budget/);
      expect(restart).not.toHaveBeenCalled();
      const probe = fakeExec({});
      await expect(
        runInstanceProbe({
          file: 'x',
          args: [],
          timeoutMs: budget,
          execFileImpl: probe,
        }),
      ).resolves.toBeNull();
      expect(probe).not.toHaveBeenCalled();
    },
  );
});

let server: Server | undefined;
const requests: string[] = [];
async function listener() {
  server = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.setHeader('content-type', 'application/json');
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server!.listen(0, LOOPBACK, resolve));
  return `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  requests.length = 0;
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

describe('HTTP calls', () => {
  it('llamaApi serves a fractional caller budget', async () => {
    const url = await listener();
    expect(
      await llamaApi({ url, key: KEY })('/props', FRACTIONAL_REQUEST_MS),
    ).toEqual({ ok: true });
  });

  it('llamaApi does not call out with a spent budget', async () => {
    const url = await listener();
    expect(await llamaApi({ url, key: KEY })('/props', SPENT_MS)).toBeNull();
    expect(await llamaApi({ url, key: KEY })('/props', 0)).toBeNull();
    expect(requests).toEqual([]);
  });

  it('callOllama refuses a spent or non-finite timeout without a request', async () => {
    const url = await listener();
    expect(
      await callOllama({ url, path: '/x', timeoutMs: SPENT_MS }),
    ).toBeNull();
    expect(
      await callOllama({ url, path: '/x', timeoutMs: Number.NaN }),
    ).toBeNull();
    expect(requests).toEqual([]);
    expect(
      await callOllama({ url, path: '/x', timeoutMs: FRACTIONAL_REQUEST_MS }),
    ).toEqual({ ok: true });
  });

  it('browserRequest serves a fractional timeout and rejects a spent one', async () => {
    const url = await listener();
    const call = (timeoutMs: number) =>
      browserRequest({
        transport: new URL(url),
        identity: browserIdentity(url),
        method: 'GET',
        body: '',
        timeoutMs,
        path: '/p',
      });
    expect((await call(FRACTIONAL_REQUEST_MS)).status).toBe(OK);
    await expect(call(SPENT_MS)).rejects.toThrow(/budget/);
    await expect(call(0)).rejects.toThrow(/budget/);
    expect(requests).toEqual(['/p']);
  });
});

describe('recovery deadline boundary', () => {
  const canonical = (): RecoverySample => ({
    httpStatus: OK,
    mode: 'local',
    status: 'answer',
    ids: [...COLD_EXPECTED.ids],
    citations: [...COLD_EXPECTED.citationIds],
    ms: 1,
    modelCalls: 1,
  });

  it('starts no poll when under one whole millisecond is left', async () => {
    let clock = 0;
    const budgets: (number | undefined)[] = [];
    let asked = 0;
    await runRecovery({
      ask: async (budget) => {
        budgets.push(budget);
        asked += 1;
        return asked === 1
          ? canonical()
          : ({ httpStatus: 503, mode: null } as RecoverySample);
      },
      control: { cut: async () => undefined, restore: async () => undefined },
      now: () => clock,
      // The first sleep lands 0.5 ms before the deadline.
      sleep: async () => void (clock += NEARLY_SPENT_STEP_MS),
      timeoutMs: RECOVERY_TIMEOUT_MS,
      pollMs: POLL_MS,
    });
    expect(budgets.slice(2).every((b) => b === undefined || b >= 1)).toBe(true);
    expect(budgets).toEqual([undefined, undefined]);
  });
});

describe('restartAndWait with a spent budget', () => {
  it.each([0, SPENT_MS, Number.NaN])(
    'runs neither the probe nor the restart for %s ms',
    async (timeoutMs) => {
      const probe = vi.fn(async () => null);
      const restart = vi.fn(async () => undefined);
      const result = await restartAndWait({
        restart,
        probe,
        api: async () => null,
        alias: 'a',
        expectedProfile: profileByName('qwen3-1.7b'),
        timeoutMs,
        pollMs: POLL_MS,
        sleep: async () => undefined,
        now: () => 0,
      });
      expect(result.ready).toBe(false);
      expect(!result.ready && result.error).toMatch(/budget/);
      expect(probe).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
    },
  );
});

describe('a restart hook that runs out the budget', () => {
  const TIMEOUT_MS = 1_000;
  const instance = { pid: 1, startTime: 'a' };
  const run = (failAt: number) => {
    let clock = 0;
    return restartAndWait({
      restart: async () => {
        clock = failAt;
        throw new Error('SIGTERM');
      },
      probe: async () => instance,
      api: async () => null,
      alias: 'a',
      expectedProfile: profileByName('qwen3-1.7b'),
      timeoutMs: TIMEOUT_MS,
      pollMs: POLL_MS,
      sleep: async () => undefined,
      now: () => clock,
    });
  };

  it('names the budget when the hook was killed at the deadline', async () => {
    const result = await run(TIMEOUT_MS);
    expect(!result.ready && result.error).toMatch(
      /budget.*SIGTERM|SIGTERM.*budget/,
    );
  });

  it('reports only the failure when budget was left', async () => {
    const result = await run(POLL_MS);
    expect(!result.ready && result.error).toBe(
      'cold-restart command failed: SIGTERM',
    );
  });
});
