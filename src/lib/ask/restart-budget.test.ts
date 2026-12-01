// O6 (one monotonic deadline), O3 gate side (listener owner, advertised model,
// live profile) and the evaluator cases of gate G4 for the llama-server cold
// restart. Time is injected, so every case is deterministic.
import { createServer, type Server } from 'node:http';
import { createConnection } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELECTOR_CONTEXT_TOKENS } from '../../../services/ask/ollama.ts';
import {
  llamaApi,
  profileByName,
  observedProfile,
  profileFailures,
  restartAndWait,
  runInstanceProbe,
  type Instance,
} from '../../../tests/ask/llama-server.ts';

const ALIAS = `qwen3-1.7b@sha256-${'c'.repeat(64)}`;
const QWEN = profileByName('qwen3-1.7b');
const GEMMA = profileByName('gemma4-e4b');
const EXPECTED_LLAMA_PROFILE = QWEN;
const FAKE_KEY = 'fake-test-key-0123456789';
const LOOPBACK = '127.0.0.1';
const TIMEOUT_MS = 100;
const POLL_MS = 40;
const OLD: Instance = { pid: 100, startTime: '2026-12-01T08:00:00Z' };
const NEW: Instance = { pid: 200, startTime: '2026-12-01T09:00:00Z' };
const GOOD_PROPS = {
  model_alias: ALIAS,
  total_slots: EXPECTED_LLAMA_PROFILE.parallelSlots,
  default_generation_settings: { n_ctx: EXPECTED_LLAMA_PROFILE.contextTokens },
};

/** A clock that only moves when a step costs time or the loop sleeps. */
function clockHarness() {
  const state = { clock: 0 };
  return {
    state,
    now: () => state.clock,
    sleep: vi.fn(async (ms: number) => void (state.clock += ms)),
  };
}

interface Step {
  healthy?: boolean;
  models?: string[];
  props?: unknown;
  /** Time this call costs on the injected clock. */
  cost?: number;
}

function fakeApi(
  clock: { state: { clock: number } },
  steps: { health?: Step; models?: Step; props?: Step } = {},
) {
  const calls: { path: string; budgetMs: number | undefined; at: number }[] =
    [];
  const api = async (path: string, budgetMs?: number) => {
    calls.push({ path, budgetMs, at: clock.state.clock });
    const key =
      path === '/health'
        ? 'health'
        : path === '/v1/models'
          ? 'models'
          : 'props';
    const step = steps[key] ?? {};
    clock.state.clock += step.cost ?? 0;
    if (path === '/health')
      return step.healthy === false ? { status: 'loading' } : { status: 'ok' };
    if (path === '/v1/models')
      return { data: (step.models ?? [ALIAS]).map((id) => ({ id })) };
    return step.props === undefined ? GOOD_PROPS : step.props;
  };
  return { api, calls };
}

function run(
  clock: ReturnType<typeof clockHarness>,
  over: Partial<Parameters<typeof restartAndWait>[0]> & {
    api: Parameters<typeof restartAndWait>[0]['api'];
  },
) {
  const flip = { restarted: false };
  return restartAndWait({
    restart: async () => void (flip.restarted = true),
    probe: async () => (flip.restarted ? NEW : OLD),
    alias: ALIAS,
    expectedProfile: EXPECTED_LLAMA_PROFILE,
    timeoutMs: TIMEOUT_MS,
    pollMs: POLL_MS,
    sleep: clock.sleep,
    now: clock.now,
    ...over,
  });
}

describe('restart deadline (O6)', () => {
  it('rejects a readiness result that arrives after the budget', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock, { health: { cost: 211 } });
    const result = await run(clock, { api });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/after the 100 ms budget/);
  });

  it.each([
    ['/v1/models', { models: { cost: TIMEOUT_MS + 1 } }],
    ['/props', { props: { cost: TIMEOUT_MS + 1 } }],
  ])(
    'rejects a late %s answer even when everything matches',
    async (_p, steps) => {
      const clock = clockHarness();
      const { api } = fakeApi(clock, steps);
      expect((await run(clock, { api })).ready).toBe(false);
    },
  );

  it('rejects an instance probe that finishes after the budget', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock);
    const flip = { restarted: false };
    const result = await run(clock, {
      api,
      restart: async () => void (flip.restarted = true),
      probe: async () => {
        if (flip.restarted) clock.state.clock += TIMEOUT_MS + 1;
        return flip.restarted ? NEW : OLD;
      },
    });
    expect(result.ready).toBe(false);
  });

  it('accepts a result that finishes exactly at the deadline', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock);
    const flip = { restarted: false };
    const result = await run(clock, {
      api,
      restart: async () => void (flip.restarted = true),
      probe: async () => {
        if (flip.restarted) clock.state.clock += TIMEOUT_MS;
        return flip.restarted ? NEW : OLD;
      },
    });
    expect(result.ready).toBe(true);
  });

  it('never starts a poll at the deadline', async () => {
    const clock = clockHarness();
    const { api, calls } = fakeApi(clock, { health: { healthy: false } });
    const result = await run(clock, { api, pollMs: TIMEOUT_MS });
    expect(result.ready).toBe(false);
    expect(calls.map(({ at }) => at)).toEqual([0]);
    expect(clock.state.clock).toBe(TIMEOUT_MS);
  });

  it('never starts a poll after the deadline', async () => {
    const clock = clockHarness();
    const { api, calls } = fakeApi(clock, {
      health: { healthy: false, cost: 3 * TIMEOUT_MS },
    });
    await run(clock, { api });
    expect(calls).toHaveLength(1);
    expect(clock.sleep).not.toHaveBeenCalled();
  });

  it('cuts the last sleep to the remaining budget', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock, { health: { healthy: false } });
    await run(clock, { api, pollMs: 60 });
    expect(clock.sleep.mock.calls.map(([ms]) => ms)).toEqual([60, 40]);
  });

  it('passes the remaining budget into every request and the probe', async () => {
    const clock = clockHarness();
    const { api, calls } = fakeApi(clock, {
      health: { cost: 10 },
      models: { cost: 10 },
    });
    const budgets: number[] = [];
    const flip = { restarted: false };
    const result = await run(clock, {
      api,
      restart: async () => void (flip.restarted = true),
      probe: async (budgetMs?: number) => {
        if (flip.restarted) budgets.push(budgetMs ?? -1);
        return flip.restarted ? NEW : OLD;
      },
    });
    expect(result.ready).toBe(true);
    expect(calls.map(({ budgetMs }) => budgetMs)).toEqual([100, 90, 80]);
    expect(budgets).toEqual([80]);
  });
});

describe('llamaApi budget', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it('abandons a request that outlives the remaining budget', async () => {
    const server: Server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
    closers.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const url = `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`;
    const started = Date.now();
    expect(await llamaApi({ url, key: FAKE_KEY })('/health', 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('live profile (O3)', () => {
  it('reads the observable profile and tolerates missing fields', () => {
    expect(observedProfile(GOOD_PROPS)).toEqual({
      alias: ALIAS,
      contextTokens: EXPECTED_LLAMA_PROFILE.contextTokens,
      parallelSlots: EXPECTED_LLAMA_PROFILE.parallelSlots,
    });
    expect(observedProfile(null)).toEqual({
      alias: null,
      contextTokens: null,
      parallelSlots: null,
    });
    expect(observedProfile({ default_generation_settings: 5 })).toMatchObject({
      contextTokens: null,
    });
    expect(observedProfile({ total_slots: '1' })).toMatchObject({
      parallelSlots: null,
    });
  });

  it('passes a matching profile', () => {
    expect(profileFailures(GOOD_PROPS, ALIAS, EXPECTED_LLAMA_PROFILE)).toEqual(
      [],
    );
  });

  it.each([
    [
      'context',
      {
        ...GOOD_PROPS,
        default_generation_settings: { n_ctx: GEMMA.contextTokens },
      },
      new RegExp(`context ${GEMMA.contextTokens}`),
    ],
    ['slots', { ...GOOD_PROPS, total_slots: 4 }, /4 parallel slots/],
    [
      'alias',
      { ...GOOD_PROPS, model_alias: 'other-model' },
      /advertises model/,
    ],
  ])('fails a wrong live %s', (_name, props, message) => {
    const failures = profileFailures(props, ALIAS, EXPECTED_LLAMA_PROFILE);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(message);
  });

  it('refuses a restart whose alias matches but live profile is wrong (G4)', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock, {
      props: {
        props: {
          ...GOOD_PROPS,
          default_generation_settings: { n_ctx: 8192 },
        },
      },
    });
    const result = await run(clock, { api });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/context 8192/);
  });

  it('records the observed profile on success', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock);
    const result = await run(clock, { api });
    expect(result.ready && result.profile).toEqual({
      alias: ALIAS,
      contextTokens: EXPECTED_LLAMA_PROFILE.contextTokens,
      parallelSlots: EXPECTED_LLAMA_PROFILE.parallelSlots,
    });
  });

  it('keeps polling after a wrong profile in case the old process is leaving', async () => {
    const clock = clockHarness();
    let reads = 0;
    const { api } = fakeApi(clock);
    const result = await run(clock, {
      api: async (path, budgetMs) => {
        if (path === '/props' && reads++ === 0)
          return { ...GOOD_PROPS, total_slots: 9 };
        return api(path, budgetMs);
      },
    });
    expect(result.ready).toBe(true);
  });
});

describe('pre-occupied port and exited child (G4)', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  async function foreignListener() {
    const server: Server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        req.url === '/health'
          ? '{"status":"ok"}'
          : req.url === '/v1/models'
            ? JSON.stringify({ data: [{ id: ALIAS }] })
            : JSON.stringify(GOOD_PROPS),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
    closers.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    return `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`;
  }

  const reachable = (url: string) =>
    new Promise<boolean>((resolve) => {
      const { port, hostname } = new URL(url);
      const socket = createConnection(Number(port), hostname)
        .once('connect', () => {
          socket.destroy();
          resolve(true);
        })
        .once('error', () => resolve(false));
    });

  it('is no success when the child exits 1 and a healthy foreign listener answers', async () => {
    const url = await foreignListener();
    const result = await restartAndWait({
      restart: async () => {
        throw new Error('exit code 1');
      },
      probe: async () => OLD,
      api: llamaApi({ url, key: FAKE_KEY }),
      alias: ALIAS,
      expectedProfile: EXPECTED_LLAMA_PROFILE,
      timeoutMs: 500,
      pollMs: 10,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
    });
    expect(result).toEqual({
      ready: false,
      error: 'cold-restart command failed: exit code 1',
    });
  });

  it('is no success when the child exited 0 but the foreign listener keeps the port', async () => {
    const url = await foreignListener();
    // Time moves only between polls, so slow real HTTP round trips under
    // full-suite load cannot use up the budget before the instance check.
    const { now, sleep } = clockHarness();
    const result = await restartAndWait({
      restart: async () => undefined,
      probe: async () => OLD,
      api: llamaApi({ url, key: FAKE_KEY }),
      alias: ALIAS,
      expectedProfile: EXPECTED_LLAMA_PROFILE,
      timeoutMs: 150,
      pollMs: 10,
      sleep,
      now,
    });
    expect(!result.ready && result.error).toMatch(/not a new process instance/);
  });

  it('leaves no listener behind once the fakes are closed', async () => {
    const url = await foreignListener();
    expect(await reachable(url)).toBe(true);
    for (const close of closers.splice(0)) await close();
    expect(await reachable(url)).toBe(false);
  });

  it('a probe command that never answers gives no evidence within its budget', async () => {
    const started = Date.now();
    const evidence = await runInstanceProbe({
      file: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      timeoutMs: 200,
    });
    expect(evidence).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('one absolute deadline from the start (lane 1, restart timer)', () => {
  const fastApi = (clock: ReturnType<typeof clockHarness>) =>
    fakeApi(clock).api;

  it('rejects a slow restart hook although every probe is instant', async () => {
    const clock = clockHarness();
    const HOOK_MS = TIMEOUT_MS + 30;
    const result = await run(clock, {
      api: fastApi(clock),
      restart: async () => void (clock.state.clock += HOOK_MS),
    });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/after the 100 ms budget/);
  });

  it('passes the remaining budget to the restart hook', async () => {
    const clock = clockHarness();
    const PROBE_MS = 60;
    const seen: number[] = [];
    const flip = { restarted: false };
    await run(clock, {
      api: fastApi(clock),
      probe: async () => {
        clock.state.clock += flip.restarted ? 0 : PROBE_MS;
        return flip.restarted ? NEW : OLD;
      },
      restart: async (budgetMs?: number) => {
        seen.push(budgetMs ?? -1);
        flip.restarted = true;
      },
    });
    expect(seen).toEqual([TIMEOUT_MS - PROBE_MS]);
  });

  it('does not restart when the first probe used the whole budget', async () => {
    const clock = clockHarness();
    const restart = vi.fn(async () => undefined);
    const result = await run(clock, {
      api: fastApi(clock),
      probe: async () => {
        clock.state.clock += TIMEOUT_MS;
        return OLD;
      },
      restart,
    });
    expect(restart).not.toHaveBeenCalled();
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/budget/);
  });

  it('counts the first probe against the same deadline', async () => {
    const clock = clockHarness();
    const flip = { restarted: false };
    const result = await run(clock, {
      api: fastApi(clock),
      probe: async () => {
        clock.state.clock += flip.restarted ? 0 : TIMEOUT_MS - 10;
        return flip.restarted ? NEW : OLD;
      },
      restart: async () => {
        flip.restarted = true;
        clock.state.clock += 20;
      },
    });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/after the 100 ms budget/);
  });

  it('is ready when probe, hook and polls all fit in the budget', async () => {
    const clock = clockHarness();
    const flip = { restarted: false };
    const result = await run(clock, {
      api: fastApi(clock),
      probe: async () => {
        clock.state.clock += 10;
        return flip.restarted ? NEW : OLD;
      },
      restart: async () => {
        flip.restarted = true;
        clock.state.clock += 20;
      },
    });
    expect(result.ready).toBe(true);
  });

  it('measures the reported time from the restart, not the first probe', async () => {
    const clock = clockHarness();
    const flip = { restarted: false };
    const result = await run(clock, {
      api: fastApi(clock),
      probe: async () => {
        clock.state.clock += flip.restarted ? 0 : 30;
        return flip.restarted ? NEW : OLD;
      },
      restart: async () => {
        flip.restarted = true;
        clock.state.clock += 20;
      },
    });
    expect(result.ready && result.ms).toBe(20);
  });
});

describe('restart check against the reviewed profile', () => {
  const props = (contextTokens: number | undefined, slots = 1) => ({
    model_alias: ALIAS,
    total_slots: slots,
    default_generation_settings:
      contextTokens === undefined ? {} : { n_ctx: contextTokens },
  });

  it.each([
    ['Gemma', GEMMA],
    ['Qwen', QWEN],
  ])('passes %s at its own context and one slot', (_name, profile) => {
    expect(
      profileFailures(
        props(profile.contextTokens, profile.parallelSlots),
        ALIAS,
        profile,
      ),
    ).toEqual([]);
  });

  it('fails Gemma at the request budget as server context', () => {
    const failures = profileFailures(
      props(SELECTOR_CONTEXT_TOKENS),
      ALIAS,
      GEMMA,
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(
      new RegExp(
        `context ${SELECTOR_CONTEXT_TOKENS}, not ${GEMMA.contextTokens}`,
      ),
    );
  });

  it('fails a missing context instead of skipping the comparison', () => {
    const failures = profileFailures(props(undefined), ALIAS, QWEN);
    expect(failures.join()).toMatch(/did not report its context/);
    expect(profileFailures({}, ALIAS, QWEN).join()).toMatch(
      /did not report its context/,
    );
  });

  it('restarts to ready with Gemma at its context', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock, {
      props: { props: props(GEMMA.contextTokens, GEMMA.parallelSlots) },
    });
    const result = await run(clock, { api, expectedProfile: GEMMA });
    expect(result.ready).toBe(true);
  });

  it('never ends ready when the server context is missing', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock, { props: { props: props(undefined) } });
    const result = await run(clock, { api });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/did not report its context/);
  });

  it('fails an alias with no reviewed profile before restarting anything', async () => {
    const clock = clockHarness();
    const { api } = fakeApi(clock);
    let restarted = false;
    const result = await run(clock, {
      api,
      expectedProfile: null,
      restart: async () => void (restarted = true),
    });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(/no reviewed profile/);
    expect(restarted).toBe(false);
  });
});
