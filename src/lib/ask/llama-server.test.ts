import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  coldRestartCommand,
  coldUnavailableReason,
  gatewayModelFailures,
  instanceChange,
  instanceProbeCommand,
  llamaApi,
  llamaIdentity,
  llamaSettings,
  modelRuntime,
  modelSettings,
  modelSettingsEnv,
  parseInstance,
  readApiKey,
  redactSecret,
  restartAndWait,
  runInstanceProbe,
  runRestartCommand,
  safeAskEnvironment,
  withGatewayUrl,
  type Instance,
  type LlamaSettings,
  profileByName,
} from '../../../tests/ask/llama-server.ts';
import {
  DEFAULT_LLAMA_ALIAS,
  DEFAULT_LLAMA_MODEL_SHA256,
} from '../../../services/ask/llama.ts';
import { recoveryPlan } from '../../../tests/ask/remote-ollama.ts';
import { startCuttableProxy } from '../../../tests/ask/ollama-proxy.ts';
import { coldGate, modelGate } from '../../../tests/ask/gate.ts';

const LOOPBACK = '127.0.0.1';
const FAKE_KEY = 'fake-test-key-0123456789';
const DIGEST = 'c'.repeat(64);
const ALIAS = `qwen3-1.7b@sha256-${DIGEST}`;
const EXPECTED_LLAMA_PROFILE = profileByName('qwen3-1.7b');
const BUILD = 'b12867-fake';
/** What the reviewed profile's server reports on /props. */
const PROPS = {
  build_info: BUILD,
  total_slots: EXPECTED_LLAMA_PROFILE.parallelSlots,
  default_generation_settings: { n_ctx: EXPECTED_LLAMA_PROFILE.contextTokens },
};
const LAN_URL = 'http://192.0.2.55:8080';
const KEY_FILE = '/run/secrets/llama-key';
const SHORT_TIMEOUT_MS = 300;

const llamaEnv = (extra: Record<string, string | undefined> = {}) => ({
  ASK_MODEL_RUNTIME: 'llama-server',
  ASK_LLAMA_URL: LAN_URL,
  ASK_LLAMA_API_KEY_FILE: KEY_FILE,
  ASK_LLAMA_MODEL_ALIAS: ALIAS,
  ...extra,
});
const settings = (extra?: Record<string, string | undefined>) =>
  llamaSettings(llamaEnv(extra));
/** The Ollama runtime is never the default; tests that mean it say so. */
const OLLAMA_ENV = { ASK_MODEL_RUNTIME: 'ollama' };
const ollamaSettings = () => modelSettings(OLLAMA_ENV);

// The evaluator uses the gateway's own parsers, so these pin the shared rules.
describe('modelRuntime', () => {
  it('defaults to llama-server and accepts both names', () => {
    expect(modelRuntime({})).toBe('llama-server');
    expect(modelRuntime({ ASK_MODEL_RUNTIME: '' })).toBe('llama-server');
    expect(modelRuntime({ ASK_MODEL_RUNTIME: 'ollama' })).toBe('ollama');
    expect(modelRuntime({ ASK_MODEL_RUNTIME: 'llama-server' })).toBe(
      'llama-server',
    );
  });

  it.each(['vllm', 'Ollama', ' llama-server ', '  '])('refuses %j', (value) => {
    expect(() => modelRuntime({ ASK_MODEL_RUNTIME: value })).toThrow(
      /ASK_MODEL_RUNTIME/,
    );
  });
});

describe('llamaSettings', () => {
  it('reads url, alias and key file and drops the trailing slash', () => {
    expect(settings({ ASK_LLAMA_URL: `${LAN_URL}/` })).toEqual({
      runtime: 'llama-server',
      url: LAN_URL,
      host: '192.0.2.55:8080',
      remote: true,
      alias: ALIAS,
      aliasDigest: DIGEST,
      keyFile: KEY_FILE,
    });
  });

  it.each([undefined, ''])(
    'uses the gateway’s reviewed alias when none is set (%j)',
    (alias) => {
      const result = settings({ ASK_LLAMA_MODEL_ALIAS: alias });
      expect(result.alias).toBe(DEFAULT_LLAMA_ALIAS);
      expect(result.aliasDigest).toBe(DEFAULT_LLAMA_MODEL_SHA256);
    },
  );

  it('marks loopback as not remote and an alias without a digest as unpinned', () => {
    const local = settings({
      ASK_LLAMA_URL: 'http://127.0.0.1:8080',
      ASK_LLAMA_MODEL_ALIAS: 'qwen3-1.7b',
    });
    expect(local.remote).toBe(false);
    expect(local.aliasDigest).toBeNull();
  });

  it.each([
    ['ASK_LLAMA_URL', undefined],
    ['ASK_LLAMA_API_KEY_FILE', undefined],
    ['ASK_LLAMA_API_KEY_FILE', ''],
  ])('requires %s (value %j)', (name, value) => {
    expect(() => settings({ [name]: value })).toThrow(new RegExp(name));
  });

  it.each([
    'ftp://192.0.2.55:8080',
    'http://user:pw@192.0.2.55:8080',
    'http://192.0.2.55:8080/v1',
    ` ${LAN_URL}`,
    '  ',
    'not a url',
  ])('rejects the URL %j', (url) => {
    expect(() => settings({ ASK_LLAMA_URL: url })).toThrow(/ASK_LLAMA_URL/);
  });

  it.each([
    ['whitespace', 'two words'],
    ['surrounding whitespace', ` ${ALIAS}`],
    ['a full-width at sign', 'qwen3-1.7b＠sha256-' + DIGEST],
    ['a Cyrillic look-alike', 'qwen3-1.7b@sha256-а' + DIGEST.slice(1)],
    ['a control character', 'qwen3\u0007'],
    ['a non-ASCII letter', 'qwén3'],
  ])('rejects an alias with %s', (_name, alias) => {
    expect(() => settings({ ASK_LLAMA_MODEL_ALIAS: alias })).toThrow(
      /ASK_LLAMA_MODEL_ALIAS/,
    );
  });
});

describe('modelSettings', () => {
  it('returns the ollama settings when ollama is named', () => {
    const result = ollamaSettings();
    expect(result.runtime).toBe('ollama');
    if (result.runtime === 'ollama')
      expect(result.ollama.url).toBe('http://127.0.0.1:11435');
  });

  it('returns the llama-server settings for that runtime', () => {
    const result = modelSettings(llamaEnv());
    expect(result.runtime).toBe('llama-server');
    if (result.runtime === 'llama-server')
      expect(result.llama.alias).toBe(ALIAS);
  });

  it('ignores llama settings while the runtime is ollama', () => {
    expect(
      modelSettings({ ...llamaEnv(), ASK_MODEL_RUNTIME: 'ollama' }).runtime,
    ).toBe('ollama');
  });
});

describe('readApiKey', () => {
  it('returns the trimmed content', () => {
    expect(readApiKey(KEY_FILE, () => ` ${FAKE_KEY}\n`)).toBe(FAKE_KEY);
  });

  it('fails without leaking the content or the OS message', () => {
    expect(() =>
      readApiKey(KEY_FILE, () => {
        throw new Error(`EACCES ${FAKE_KEY}`);
      }),
    ).toThrow('ASK_LLAMA_API_KEY_FILE could not be read');
    expect(() => readApiKey(KEY_FILE, () => ' \n')).toThrow(
      'ASK_LLAMA_API_KEY_FILE is empty',
    );
  });
});

describe('redactSecret and safeAskEnvironment', () => {
  it('removes every occurrence of the secret', () => {
    expect(redactSecret(`a ${FAKE_KEY} b ${FAKE_KEY}`, FAKE_KEY)).toBe(
      'a <redacted> b <redacted>',
    );
    expect(redactSecret('plain', undefined)).toBe('plain');
    expect(redactSecret('plain', '')).toBe('plain');
  });

  it('keeps ASK_ lines, hides key file paths and secret-like values', () => {
    expect(
      safeAskEnvironment([
        'ASK_MODEL_RUNTIME=llama-server',
        `ASK_LLAMA_API_KEY_FILE=${KEY_FILE}`,
        `ASK_LLAMA_API_KEY=${FAKE_KEY}`,
        'ASK_TOKEN=x',
        'PATH=/bin',
      ]),
    ).toEqual([
      'ASK_MODEL_RUNTIME=llama-server',
      'ASK_LLAMA_API_KEY_FILE=<set>',
      'ASK_LLAMA_API_KEY=<redacted>',
      'ASK_TOKEN=<redacted>',
    ]);
    expect(safeAskEnvironment(['ASK_LLAMA_API_KEY_FILE='])).toEqual([
      'ASK_LLAMA_API_KEY_FILE=<unset>',
    ]);
  });
});

describe('gatewayModelFailures', () => {
  const printenv = (env: Record<string, string | undefined>) =>
    Object.entries(env)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}=${value}`)
      .join('\n');
  const expected = () => modelSettings(llamaEnv());

  it('accepts a matching gateway without comparing the key file path', () => {
    expect(
      gatewayModelFailures(
        printenv({
          ...llamaEnv(),
          ASK_LLAMA_API_KEY_FILE: '/other/path/in/container',
        }),
        expected(),
      ),
    ).toEqual([]);
  });

  it('reports a different runtime, URL and alias', () => {
    expect(
      gatewayModelFailures(
        printenv({ ...llamaEnv({ ASK_MODEL_RUNTIME: 'ollama' }) }),
        expected(),
      )[0],
    ).toMatch(/runtime/);
    const failures = gatewayModelFailures(
      printenv(
        llamaEnv({
          ASK_LLAMA_URL: 'http://192.0.2.99:8080',
          ASK_LLAMA_MODEL_ALIAS: 'other',
        }),
      ),
      expected(),
    );
    expect(failures).toHaveLength(2);
    expect(failures.join()).toContain('http://192.0.2.99:8080');
    expect(failures.join()).toContain('other');
  });

  it('reports a gateway without a key file, never the file or key', () => {
    const failures = gatewayModelFailures(
      printenv(llamaEnv({ ASK_LLAMA_API_KEY_FILE: undefined })),
      expected(),
    );
    expect(failures.join()).toMatch(/ASK_LLAMA_API_KEY_FILE/);
    expect(failures.join()).not.toContain(KEY_FILE);
  });

  it('reports invalid gateway settings', () => {
    expect(
      gatewayModelFailures(
        printenv(llamaEnv({ ASK_LLAMA_URL: 'ftp://x' })),
        expected(),
      )[0],
    ).toMatch(/invalid/);
  });

  it('flags a gateway on llama-server when ollama is evaluated', () => {
    const failures = gatewayModelFailures(
      printenv(llamaEnv()),
      ollamaSettings(),
    );
    expect(failures[0]).toMatch(/runtime/);
  });

  it('keeps the Ollama comparison for the ollama runtime', () => {
    expect(gatewayModelFailures('ASK_X=1', ollamaSettings())).toEqual([]);
    expect(
      gatewayModelFailures(
        'ASK_OLLAMA_URL=http://192.0.2.50:11434',
        ollamaSettings(),
      )[0],
    ).toMatch(/Ollama at/);
  });

  it('compares against the recovery proxy URL', () => {
    const proxied = withGatewayUrl(
      expected(),
      'http://host.docker.internal:11436',
    );
    expect(
      gatewayModelFailures(
        printenv(
          llamaEnv({ ASK_LLAMA_URL: 'http://host.docker.internal:11436' }),
        ),
        proxied,
      ),
    ).toEqual([]);
    expect(gatewayModelFailures(printenv(llamaEnv()), proxied)).toHaveLength(1);
    const ollama = withGatewayUrl(ollamaSettings(), 'http://h:1');
    expect(ollama.runtime === 'ollama' && ollama.ollama.url).toBe('http://h:1');
  });
});

describe('recovery plan for llama-server', () => {
  it('needs a proxy and forwards to the llama-server port', () => {
    const { llama } = modelSettings(llamaEnv()) as {
      llama: LlamaSettings;
    };
    expect(() =>
      recoveryPlan({ settings: llama, urlSetting: 'ASK_LLAMA_URL' }),
    ).toThrow(/ASK_LLAMA_URL/);
    expect(
      recoveryPlan({
        settings: llama,
        urlSetting: 'ASK_LLAMA_URL',
        proxyUrl: 'http://host.docker.internal:11436',
      }),
    ).toMatchObject({
      kind: 'proxy',
      target: { host: '192.0.2.55', port: 8080 },
      gatewayUrl: 'http://host.docker.internal:11436',
    });
  });

  it('treats a loopback llama-server as remote: Compose has no container for it', () => {
    const { llama } = modelSettings(
      llamaEnv({ ASK_LLAMA_URL: 'http://127.0.0.1:8080' }),
    ) as { llama: LlamaSettings };
    expect(() =>
      recoveryPlan({
        settings: { ...llama, remote: true },
        urlSetting: 'ASK_LLAMA_URL',
      }),
    ).toThrow(/no container to pause/);
  });
});

interface FakeState {
  health: number;
  models: string[];
  authorizations: (string | undefined)[];
  props: unknown;
}
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function fakeLlama(initial: Partial<FakeState> = {}) {
  const state: FakeState = {
    health: 200,
    models: [ALIAS],
    authorizations: [],
    props: PROPS,
    ...initial,
  };
  const server: Server = createServer((req, res) => {
    state.authorizations.push(req.headers.authorization);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health') {
      res.statusCode = state.health;
      res.end(
        JSON.stringify({ status: state.health === 200 ? 'ok' : 'loading' }),
      );
    } else if (req.url === '/v1/models')
      res.end(JSON.stringify({ data: state.models.map((id) => ({ id })) }));
    else if (req.url === '/props') res.end(JSON.stringify(state.props));
    else if (req.url === '/redirect') {
      res.statusCode = 302;
      res.setHeader('Location', state.models[0]);
      res.end();
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const port = (server.address() as AddressInfo).port;
  return { state, port, url: `http://${LOOPBACK}:${port}` };
}

describe('llamaApi', () => {
  it('sends the bearer key and parses JSON', async () => {
    const fake = await fakeLlama();
    const api = llamaApi({ url: fake.url, key: FAKE_KEY });
    expect(await api('/props')).toEqual(PROPS);
    expect(fake.state.authorizations).toEqual([`Bearer ${FAKE_KEY}`]);
  });

  it('returns null for a non-2xx answer, an unreachable host and a redirect', async () => {
    const fake = await fakeLlama({ health: 503 });
    const api = llamaApi({ url: fake.url, key: FAKE_KEY });
    expect(await api('/health')).toBeNull();
    expect(await api('/missing')).toBeNull();
    const other = await fakeLlama();
    fake.state.models = [`${other.url}/props`];
    expect(await api('/redirect')).toBeNull();
    expect(other.state.authorizations).toEqual([]);
    expect(
      await llamaApi({ url: `http://${LOOPBACK}:1`, key: FAKE_KEY })('/health'),
    ).toBeNull();
  });
});

describe('llamaIdentity', () => {
  it('records runtime, host, alias, build info and that a key file is set', async () => {
    const fake = await fakeLlama();
    const identity = await llamaIdentity(
      { ...settings(), url: fake.url, host: `${LOOPBACK}:${fake.port}` },
      llamaApi({ url: fake.url, key: FAKE_KEY }),
    );
    expect(identity).toEqual({
      runtime: 'llama-server',
      url: fake.url,
      host: `${LOOPBACK}:${fake.port}`,
      remote: true,
      alias: ALIAS,
      aliasDigest: DIGEST,
      aliasListed: true,
      buildInfo: BUILD,
      apiKeyFileSet: true,
    });
    expect(fake.state.authorizations).toEqual([
      `Bearer ${FAKE_KEY}`,
      `Bearer ${FAKE_KEY}`,
    ]);
    expect(JSON.stringify(identity)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(identity)).not.toContain(KEY_FILE);
  });

  it('reports a missing alias and unreadable props as null/false', async () => {
    const fake = await fakeLlama({ models: ['other'], props: 'nope' });
    const api = llamaApi({ url: fake.url, key: FAKE_KEY });
    const identity = await llamaIdentity(settings(), api);
    expect(identity.aliasListed).toBe(false);
    expect(identity.buildInfo).toBeNull();
    const down = await llamaIdentity(
      settings(),
      llamaApi({ url: `http://${LOOPBACK}:1`, key: FAKE_KEY }),
    );
    expect(down.aliasListed).toBeNull();
    expect(down.buildInfo).toBeNull();
  });
});

describe('restartAndWait', () => {
  const OLD: Instance = { pid: 100, startTime: '2026-11-30T08:00:00Z' };
  const NEW: Instance = { pid: 200, startTime: '2026-11-30T09:00:00Z' };
  /** Reports `first` until the restart ran, then `then`. */
  const probeFlip = (first: Instance | null, then: Instance | null) => {
    const state = { restarted: false };
    return {
      state,
      probe: async () => (state.restarted ? then : first),
      restart: async () => void (state.restarted = true),
    };
  };
  /**
   * Time that advances only while sleeping between polls, so a slow fake HTTP
   * round trip under full-suite load cannot use up the deadline.
   */
  const pollClock = () => {
    let elapsed = 0;
    return {
      now: () => elapsed,
      sleep: async (ms: number) => {
        elapsed += ms;
        await new Promise((resolve) => setTimeout(resolve, ms));
      },
    };
  };
  const run = (
    over: Partial<Parameters<typeof restartAndWait>[0]> & { url: string },
  ) =>
    restartAndWait({
      ...probeFlip(OLD, NEW),
      api: llamaApi({ url: over.url, key: FAKE_KEY }),
      alias: ALIAS,
      expectedProfile: EXPECTED_LLAMA_PROFILE,
      timeoutMs: SHORT_TIMEOUT_MS,
      pollMs: 10,
      ...pollClock(),
      ...over,
    });

  it('restarts, then reports ready once health is ok and the alias is listed', async () => {
    const fake = await fakeLlama({ health: 503 });
    const flip = probeFlip(OLD, NEW);
    const restart = vi.fn(async () => {
      await flip.restart();
      setTimeout(() => (fake.state.health = 200), 40);
    });
    const result = await run({ url: fake.url, restart, probe: flip.probe });
    expect(restart).toHaveBeenCalledOnce();
    expect(result.ready).toBe(true);
    if (result.ready) {
      expect(result.ms).toBeGreaterThanOrEqual(0);
      expect(result.instance).toEqual({ before: OLD, after: NEW });
    }
  });

  it('fails with a safe message when the command fails, without polling', async () => {
    const fake = await fakeLlama();
    const result = await run({
      url: fake.url,
      restart: async () => {
        throw new Error(`ssh failed with ${FAKE_KEY}`);
      },
      secret: FAKE_KEY,
    });
    expect(result).toEqual({
      ready: false,
      error: 'cold-restart command failed: ssh failed with <redacted>',
    });
    expect(fake.state.authorizations).toEqual([]);
  });

  it('fails when the server never becomes ready before the timeout', async () => {
    const fake = await fakeLlama({ health: 503 });
    const result = await run({ url: fake.url });
    expect(result).toMatchObject({ ready: false });
    expect(!result.ready && result.error).toMatch(/not ready .*\/health/);
  });

  it('fails when it is ready but the alias is missing after the restart', async () => {
    const fake = await fakeLlama({
      models: ['qwen3-1.7b@sha256-' + 'd'.repeat(64)],
    });
    const result = await run({ url: fake.url });
    expect(!result.ready && result.error).toMatch(/does not list .*alias/);
    expect(!result.ready && result.error).not.toContain(FAKE_KEY);
  });

  it('polls until the deadline using the injected clock', async () => {
    let clock = 0;
    const sleep = vi.fn(async (ms: number) => void (clock += ms));
    const result = await restartAndWait({
      ...probeFlip(OLD, NEW),
      api: async () => null,
      alias: ALIAS,
      expectedProfile: EXPECTED_LLAMA_PROFILE,
      timeoutMs: 100,
      pollMs: 40,
      sleep,
      now: () => clock,
    });
    expect(result.ready).toBe(false);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('rejects a no-op restart: same pid and start time is a warm server', async () => {
    const fake = await fakeLlama();
    const result = await run({
      url: fake.url,
      probe: async () => OLD,
    });
    expect(result.ready).toBe(false);
    expect(!result.ready && result.error).toMatch(
      /not a new process instance.*same pid/,
    );
  });

  it('rejects a reused pid with an unchanged start time', async () => {
    const fake = await fakeLlama();
    const flip = probeFlip(OLD, { pid: 200, startTime: OLD.startTime });
    const result = await run({ url: fake.url, ...flip });
    expect(!result.ready && result.error).toMatch(/same start time/);
  });

  it('is not measured when there is no instance evidence before the restart', async () => {
    const fake = await fakeLlama();
    const restart = vi.fn(async () => undefined);
    const result = await run({
      url: fake.url,
      restart,
      probe: async () => null,
    });
    expect(restart).not.toHaveBeenCalled();
    expect(!result.ready && result.error).toMatch(/before the restart/);
  });

  it('is not measured when there is no instance evidence after the restart', async () => {
    const fake = await fakeLlama();
    const result = await run({ url: fake.url, ...probeFlip(OLD, null) });
    expect(!result.ready && result.error).toMatch(/after the restart/);
  });

  it('keeps polling while the old process still owns the listener', async () => {
    const fake = await fakeLlama();
    let polls = 0;
    const result = await run({
      url: fake.url,
      restart: async () => undefined,
      probe: async () => (polls++ < 3 ? OLD : NEW),
    });
    expect(result.ready).toBe(true);
    expect(polls).toBeGreaterThan(3);
  });

  it('never probes the instance on a server that is not ready', async () => {
    const fake = await fakeLlama({ health: 503 });
    const probe = vi.fn(async () => OLD);
    await run({ url: fake.url, restart: async () => undefined, probe });
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('parseInstance', () => {
  it('reads pid and start time', () => {
    expect(
      parseInstance(' {"pid": 42, "startTime": "2026-11-30T10:00:00Z"}\n'),
    ).toEqual({ pid: 42, startTime: '2026-11-30T10:00:00Z' });
  });

  it.each([
    ['empty', ''],
    ['not json', 'pid 42'],
    ['array', '[]'],
    ['no pid', '{"startTime":"t"}'],
    ['string pid', '{"pid":"42","startTime":"t"}'],
    ['zero pid', '{"pid":0,"startTime":"t"}'],
    ['fractional pid', '{"pid":4.5,"startTime":"t"}'],
    ['no start time', '{"pid":42}'],
    ['blank start time', '{"pid":42,"startTime":"  "}'],
    ['numeric start time', '{"pid":42,"startTime":5}'],
  ])('refuses %s', (_name, text) => {
    expect(parseInstance(text)).toBeNull();
  });
});

describe('instanceChange', () => {
  const OLD = { pid: 1, startTime: 'a' };
  it('accepts a new pid and a new start time', () => {
    expect(instanceChange(OLD, { pid: 2, startTime: 'b' })).toEqual({
      changed: true,
    });
  });
  it.each([
    [null, { pid: 2, startTime: 'b' }, /before the restart/],
    [OLD, null, /after the restart/],
    [OLD, { pid: 1, startTime: 'b' }, /same pid/],
    [OLD, { pid: 2, startTime: 'a' }, /same start time/],
  ])('refuses %j -> %j', (before, after, reason) => {
    const result = instanceChange(before, after);
    expect(result.changed).toBe(false);
    expect(!result.changed && result.reason).toMatch(reason);
  });
});

describe('runInstanceProbe', () => {
  const node = process.execPath;
  const probe = (script: string) =>
    runInstanceProbe({ file: node, args: ['-e', script] });

  it('parses the command output', async () => {
    await expect(
      probe('console.log(JSON.stringify({pid: 7, startTime: "t"}))'),
    ).resolves.toEqual({ pid: 7, startTime: 't' });
  });

  it.each([
    ['invalid output', 'console.log("nope")'],
    ['a failing command', 'process.exit(2)'],
  ])('gives no evidence for %s', async (_n, script) => {
    await expect(probe(script)).resolves.toBeNull();
  });

  it('gives no evidence for a missing command or a timeout', async () => {
    await expect(
      runInstanceProbe({ file: 'definitely-not-a-command-xyz', args: [] }),
    ).resolves.toBeNull();
    await expect(
      runInstanceProbe({
        file: node,
        args: ['-e', 'setTimeout(() => {}, 10000)'],
        timeoutMs: SHORT_TIMEOUT_MS,
      }),
    ).resolves.toBeNull();
  });
});

describe('instanceProbeCommand', () => {
  it('is undefined without the flag', () => {
    expect(instanceProbeCommand(['--gate'])).toBeUndefined();
  });
  it('reads the command and repeated arguments', () => {
    expect(
      instanceProbeCommand([
        '--instance-probe-command',
        'pwsh',
        '--instance-probe-arg',
        '-File',
        '--instance-probe-arg',
        'p.ps1',
      ]),
    ).toEqual({ file: 'pwsh', args: ['-File', 'p.ps1'] });
  });
  it('rejects arguments without a command and a missing value', () => {
    expect(() => instanceProbeCommand(['--instance-probe-arg', 'x'])).toThrow(
      /--instance-probe-command/,
    );
    expect(() => instanceProbeCommand(['--instance-probe-command'])).toThrow(
      /requires a value/,
    );
  });
});

describe('runRestartCommand', () => {
  const node = process.execPath;

  it('resolves when the command exits 0', async () => {
    await expect(
      runRestartCommand({ file: node, args: ['-e', ''] }),
    ).resolves.toBeUndefined();
  });

  it('passes arguments without a shell', async () => {
    await expect(
      runRestartCommand({
        file: node,
        args: [
          '-e',
          'process.exit(process.argv[1] === "a b;c" ? 0 : 9)',
          'a b;c',
        ],
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects with the exit code only, hiding output and the secret', async () => {
    const error = await runRestartCommand({
      file: node,
      args: ['-e', 'console.error(process.argv[1]); process.exit(3)', FAKE_KEY],
    }).catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('exit code 3');
  });

  it('rejects when the command does not exist', async () => {
    await expect(
      runRestartCommand({ file: 'definitely-not-a-command-xyz', args: [] }),
    ).rejects.toThrow(/ENOENT/);
  });

  it('rejects when the command outlives its timeout', async () => {
    await expect(
      runRestartCommand({
        file: node,
        args: ['-e', 'setTimeout(() => {}, 10000)'],
        timeoutMs: SHORT_TIMEOUT_MS,
      }),
    ).rejects.toThrow(/SIGTERM|timed out/);
  });
});

describe('coldRestartCommand', () => {
  it('is undefined without the flag', () => {
    expect(coldRestartCommand(['--gate'])).toBeUndefined();
  });

  it('reads the command and repeated arguments in order', () => {
    expect(
      coldRestartCommand([
        '--cold-restart-command',
        'ssh',
        '--cold-restart-arg',
        'remote-pc',
        '--cold-restart-arg',
        '-q',
        '--gate',
      ]),
    ).toEqual({ file: 'ssh', args: ['remote-pc', '-q'] });
  });

  it('rejects arguments without a command and a missing value', () => {
    expect(() => coldRestartCommand(['--cold-restart-arg', 'x'])).toThrow(
      /--cold-restart-command/,
    );
    expect(() => coldRestartCommand(['--cold-restart-command'])).toThrow(
      /requires a value/,
    );
    expect(() =>
      coldRestartCommand([
        '--cold-restart-command',
        'ssh',
        '--cold-restart-arg',
      ]),
    ).toThrow(/requires a value/);
  });
});

describe('cold gate without a measurement', () => {
  it('names the runtime without a hook "not measured", never passed', () => {
    const llama = modelSettings(llamaEnv());
    const none = { restart: false, probe: false };
    expect(coldUnavailableReason(llama, none)).toMatch(
      /--cold-restart-command/,
    );
    expect(
      coldUnavailableReason(llama, { restart: false, probe: true }),
    ).toMatch(/--cold-restart-command/);
    expect(
      coldUnavailableReason(llama, { restart: true, probe: false }),
    ).toMatch(/--instance-probe-command/);
    expect(
      coldUnavailableReason(llama, { restart: true, probe: true }),
    ).toBeNull();
    expect(coldUnavailableReason(ollamaSettings(), none)).toBeNull();
  });

  it('turns a notMeasured measurement into one failure that blocks passing', () => {
    const measurement = {
      residency: 'unknown' as const,
      startupToReadyMs: null,
      postReady: null,
      cold: null,
      notMeasured: 'no hook',
    };
    expect(coldGate(measurement)).toEqual(['cold gate not measured: no hook']);
    const result = modelGate([], measurement);
    expect(result.passed).toBe(false);
    expect(result.failures).toContain('cold gate not measured: no hook');
  });
});

describe('the recovery forwarder in front of llama-server', () => {
  it('forwards authorized requests, cuts and restores', async () => {
    const fake = await fakeLlama();
    const proxy = await startCuttableProxy({
      listenHost: LOOPBACK,
      listenPort: 0,
      target: { host: LOOPBACK, port: fake.port },
    });
    closers.push(() => proxy.close());
    const api = llamaApi({
      url: `http://${LOOPBACK}:${proxy.port}`,
      key: FAKE_KEY,
      timeoutMs: SHORT_TIMEOUT_MS,
    });
    expect(await api('/health')).toEqual({ status: 'ok' });
    expect(fake.state.authorizations).toEqual([`Bearer ${FAKE_KEY}`]);
    proxy.cut();
    expect(await api('/health')).toBeNull();
    proxy.restore();
    expect(await api('/v1/models')).toEqual({ data: [{ id: ALIAS }] });
  });
});

describe('modelSettingsEnv', () => {
  const env = { ASK_MODEL_RUNTIME: 'llama-server' };

  it.each(['http', 'gateway', 'lexical'] as const)(
    'reads the model settings in %s mode, which calls the model',
    (mode) => {
      expect(modelSettingsEnv(mode, env)).toBe(env);
    },
  );

  it('uses the defaults in index mode, which calls no model', () => {
    expect(modelSettingsEnv('index', env)).toEqual({});
  });
});
