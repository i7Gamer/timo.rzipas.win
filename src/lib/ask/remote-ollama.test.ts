import { describe, expect, it, vi } from 'vitest';
import {
  callOllama,
  composeServices,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  DEFAULT_PROXY_BIND,
  flagValue,
  gatewayOllamaFailures,
  modelDigestFromTags,
  ollamaIdentity,
  ollamaSettings,
  ollamaVersion,
  recoveryPlan,
  unloadModel,
  type OllamaApi,
} from '../../../tests/ask/remote-ollama.ts';
import { MODEL_DIGEST } from '../../../services/ask/ollama.ts';

const DIGEST = 'a'.repeat(64);
const REMOTE_URL = 'http://192.168.1.50:11434';
const OVERRIDE_DIGEST = 'b'.repeat(64);
/** Settings as given; an override model gets its pin unless one is passed. */
const settingsFor = (
  url?: string,
  model?: string,
  digest = model?.trim() && model.trim() !== DEFAULT_OLLAMA_MODEL
    ? OVERRIDE_DIGEST
    : undefined,
) =>
  ollamaSettings({
    ASK_OLLAMA_URL: url,
    ASK_OLLAMA_MODEL: model,
    ASK_OLLAMA_MODEL_DIGEST: digest,
  });

describe('ollamaSettings', () => {
  it('defaults to the packaged loopback Ollama and model', () => {
    expect(DEFAULT_OLLAMA_URL).toBe('http://127.0.0.1:11435');
    expect(DEFAULT_OLLAMA_MODEL).toBe('qwen3:1.7b');
    expect(ollamaSettings({})).toEqual({
      url: DEFAULT_OLLAMA_URL,
      host: '127.0.0.1:11435',
      model: DEFAULT_OLLAMA_MODEL,
      digest: MODEL_DIGEST,
      remote: false,
    });
  });

  it('reads the pin of an override model, as the gateway does', () => {
    expect(settingsFor(undefined, 'qwen3:4b').digest).toBe(OVERRIDE_DIGEST);
    expect(() => settingsFor(undefined, 'qwen3:4b', '')).toThrow(
      /ASK_OLLAMA_MODEL_DIGEST/,
    );
    expect(() => settingsFor(undefined, undefined, OVERRIDE_DIGEST)).toThrow(
      /ASK_OLLAMA_MODEL_DIGEST/,
    );
  });

  it('treats blank values as unset', () => {
    expect(settingsFor('  ', ' ')).toEqual(ollamaSettings({}));
  });

  it('reads a remote URL and model, trimming and dropping a trailing slash', () => {
    expect(settingsFor(` ${REMOTE_URL}/ `, ' qwen3:4b ')).toEqual({
      url: REMOTE_URL,
      host: '192.168.1.50:11434',
      model: 'qwen3:4b',
      digest: OVERRIDE_DIGEST,
      remote: true,
    });
  });

  it.each([
    'http://127.0.0.1:11435',
    'http://localhost:11434',
    'http://[::1]:11434',
  ])('treats loopback %s as local', (url) => {
    expect(settingsFor(url).remote).toBe(false);
  });

  it('treats a hostname as remote', () => {
    expect(settingsFor('https://ollama.lan').remote).toBe(true);
    expect(settingsFor('https://ollama.lan').host).toBe('ollama.lan');
  });

  it.each([
    ['not a url', /not a valid URL/],
    ['ftp://192.168.1.50:11434', /http or https/],
    ['http://user:secret@192.168.1.50:11434', /credentials/],
    ['http://192.168.1.50:11434/api', /base URL/],
    ['http://192.168.1.50:11434/?a=1', /base URL/],
    ['http://192.168.1.50:11434/#x', /base URL/],
  ])('rejects ASK_OLLAMA_URL %s', (url, message) => {
    expect(() => settingsFor(url)).toThrow(message);
  });
});

describe('flagValue', () => {
  it('returns undefined when the flag is absent', () => {
    expect(flagValue(['--gate'], '--recovery-proxy')).toBeUndefined();
  });

  it('returns the value after the flag', () => {
    expect(flagValue(['--x', 'http://h:1'], '--x')).toBe('http://h:1');
  });

  it.each([[['--x']], [['--x', '--gate']]])(
    'rejects a missing value in %j',
    (argv) => {
      expect(() => flagValue(argv, '--x')).toThrow('--x requires a value');
    },
  );
});

describe('callOllama', () => {
  const respond = (body: unknown, ok = true) =>
    vi.fn(async () => ({
      ok,
      json: async () => body,
    })) as unknown as typeof fetch;

  it('GETs without a body and returns the parsed JSON', async () => {
    const fetchImpl = respond({ models: [] });
    expect(
      await callOllama({ url: REMOTE_URL, path: '/api/ps', fetchImpl }),
    ).toEqual({ models: [] });
    const [target, init] = vi.mocked(fetchImpl).mock.calls[0];
    expect(target).toBe(REMOTE_URL + '/api/ps');
    expect(init?.method).toBeUndefined();
    expect(init?.body).toBeUndefined();
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('POSTs a JSON body', async () => {
    const fetchImpl = respond({ done: true });
    await callOllama({
      url: REMOTE_URL,
      path: '/api/generate',
      body: { model: 'm', keep_alive: 0 },
      fetchImpl,
    });
    const [, init] = vi.mocked(fetchImpl).mock.calls[0];
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ model: 'm', keep_alive: 0 }));
  });

  it('returns null for a non-OK response, a network error and a non-JSON body', async () => {
    expect(
      await callOllama({
        url: REMOTE_URL,
        path: '/x',
        fetchImpl: respond({ error: 'no' }, false),
      }),
    ).toBeNull();
    expect(
      await callOllama({
        url: REMOTE_URL,
        path: '/x',
        fetchImpl: vi.fn(async () => {
          throw new Error('ECONNREFUSED');
        }) as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await callOllama({
        url: REMOTE_URL,
        path: '/x',
        fetchImpl: vi.fn(async () => ({
          ok: true,
          json: async () => {
            throw new SyntaxError('bad json');
          },
        })) as unknown as typeof fetch,
      }),
    ).toBeNull();
  });
});

describe('modelDigestFromTags', () => {
  const tags = {
    models: [
      { name: 'other:1b', digest: 'b'.repeat(64) },
      { name: 'qwen3:4b', digest: DIGEST },
      { name: 'cloud:1', digest: 'c'.repeat(64), remote_host: 'x' },
    ],
  };

  it('finds the local model digest', () => {
    expect(modelDigestFromTags(tags, 'qwen3:4b')).toBe(DIGEST);
  });

  it('is null for a missing model, a hosted model and malformed bodies', () => {
    expect(modelDigestFromTags(tags, 'qwen3:1.7b')).toBeNull();
    expect(modelDigestFromTags(tags, 'cloud:1')).toBeNull();
    expect(modelDigestFromTags(null, 'qwen3:4b')).toBeNull();
    expect(modelDigestFromTags({}, 'qwen3:4b')).toBeNull();
    expect(modelDigestFromTags({ models: 'x' }, 'qwen3:4b')).toBeNull();
    expect(
      modelDigestFromTags(
        { models: [null, 4, { name: 'qwen3:4b' }] },
        'qwen3:4b',
      ),
    ).toBeNull();
  });
});

describe('ollamaVersion', () => {
  it('reads the version string', () => {
    expect(ollamaVersion({ version: '0.12.3' })).toBe('0.12.3');
  });

  it.each([null, {}, { version: 3 }, { version: '' }, 'x'])(
    'is null for %j',
    (body) => {
      expect(ollamaVersion(body)).toBeNull();
    },
  );
});

describe('ollamaIdentity', () => {
  const api = (responses: Record<string, unknown>): OllamaApi =>
    vi.fn(async (path: string) => responses[path] ?? null);

  it('records host, version and digest of a remote Ollama', async () => {
    const settings = settingsFor(REMOTE_URL, 'qwen3:4b');
    const identity = await ollamaIdentity(
      settings,
      api({
        '/api/version': { version: '0.12.3' },
        '/api/tags': { models: [{ name: 'qwen3:4b', digest: DIGEST }] },
      }),
    );
    expect(identity).toEqual({
      url: REMOTE_URL,
      host: '192.168.1.50:11434',
      remote: true,
      model: 'qwen3:4b',
      version: '0.12.3',
      modelDigest: DIGEST,
    });
  });

  it('uses null for what Ollama does not report', async () => {
    const identity = await ollamaIdentity(settingsFor(), api({}));
    expect(identity).toMatchObject({
      remote: false,
      version: null,
      modelDigest: null,
    });
  });
});

describe('unloadModel', () => {
  const run = async (psBodies: unknown[], timeoutMs = 10_000) => {
    let clock = 0;
    const calls: [string, object | undefined][] = [];
    let polls = 0;
    const api: OllamaApi = async (path, body) => {
      calls.push([path, body]);
      // The last reading repeats once the list is used up.
      return path === '/api/ps'
        ? psBodies[Math.min(polls++, psBodies.length - 1)]
        : {};
    };
    const residency = await unloadModel({
      api,
      model: 'qwen3:4b',
      timeoutMs,
      pollMs: 500,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    return { residency, calls, clock };
  };
  const loaded = { models: [{ name: 'qwen3:4b' }] };
  const empty = { models: [] };

  it('asks Ollama to unload the configured model first', async () => {
    const { calls } = await run([empty]);
    expect(calls[0]).toEqual([
      '/api/generate',
      { model: 'qwen3:4b', keep_alive: 0 },
    ]);
    expect(calls[1][0]).toBe('/api/ps');
  });

  it('is unloaded as soon as /api/ps omits the model', async () => {
    const { residency, calls, clock } = await run([empty]);
    expect(residency).toBe('unloaded');
    expect(calls).toHaveLength(2);
    expect(clock).toBe(0);
  });

  it('polls while the model is still resident', async () => {
    const { residency, calls, clock } = await run([loaded, loaded, empty]);
    expect(residency).toBe('unloaded');
    expect(calls.filter(([path]) => path === '/api/ps')).toHaveLength(3);
    expect(clock).toBe(1_000);
  });

  it('stays resident when the model never unloads before the deadline', async () => {
    const { residency, clock } = await run([loaded], 1_000);
    expect(residency).toBe('resident');
    expect(clock).toBe(1_000);
  });

  it('does not wait on an unreadable /api/ps', async () => {
    const { residency, calls } = await run([null]);
    expect(residency).toBe('unknown');
    expect(calls).toHaveLength(2);
  });
});

describe('composeServices', () => {
  it('requires the ollama container only for a local Ollama', () => {
    expect(composeServices(settingsFor())).toEqual([
      'website',
      'ask',
      'ollama',
    ]);
    expect(composeServices(settingsFor(REMOTE_URL))).toEqual([
      'website',
      'ask',
    ]);
  });
});

describe('gatewayOllamaFailures', () => {
  const expected = (url?: string, model?: string) => settingsFor(url, model);

  it('accepts a gateway whose settings match, defaults included', () => {
    expect(gatewayOllamaFailures('PATH=/bin\nASK_X=1\n', expected())).toEqual(
      [],
    );
    expect(
      gatewayOllamaFailures(
        `ASK_OLLAMA_URL=${REMOTE_URL}/\r\nASK_OLLAMA_MODEL=qwen3:4b\nASK_OLLAMA_MODEL_DIGEST=${OVERRIDE_DIGEST}\n`,
        expected(REMOTE_URL, 'qwen3:4b'),
      ),
    ).toEqual([]);
  });

  it('reports a different Ollama URL', () => {
    const failures = gatewayOllamaFailures(
      'ASK_OLLAMA_URL=http://10.0.0.2:11434',
      expected(REMOTE_URL),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('http://10.0.0.2:11434');
    expect(failures[0]).toContain(REMOTE_URL);
  });

  it('reports a gateway that still uses the default when a remote is expected', () => {
    expect(gatewayOllamaFailures('ASK_X=1', expected(REMOTE_URL))).toHaveLength(
      1,
    );
  });

  it('reports a different model', () => {
    const failures = gatewayOllamaFailures(
      'ASK_OLLAMA_MODEL=qwen3:1.7b',
      expected(undefined, 'qwen3:4b'),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('qwen3:4b');
  });

  it('reports a different pin of the same model', () => {
    const failures = gatewayOllamaFailures(
      `ASK_OLLAMA_MODEL=qwen3:4b\nASK_OLLAMA_MODEL_DIGEST=${'c'.repeat(64)}`,
      expected(undefined, 'qwen3:4b'),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('digest');
  });

  it('reports a gateway whose override model has no pin', () => {
    const failures = gatewayOllamaFailures(
      'ASK_OLLAMA_MODEL=qwen3:4b',
      expected(undefined, 'qwen3:4b'),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('ASK_OLLAMA_MODEL_DIGEST');
  });

  it('reports both and an unparsable gateway URL', () => {
    expect(
      gatewayOllamaFailures(
        `ASK_OLLAMA_URL=http://10.0.0.2:1\nASK_OLLAMA_MODEL=x\nASK_OLLAMA_MODEL_DIGEST=${OVERRIDE_DIGEST}`,
        expected(REMOTE_URL, 'qwen3:4b'),
      ),
    ).toHaveLength(2);
    const failures = gatewayOllamaFailures(
      'ASK_OLLAMA_URL=nonsense',
      expected(),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('not a valid URL');
  });
});

describe('recoveryPlan', () => {
  const proxy = 'http://host.docker.internal:11436';

  it('pauses the container for a local Ollama', () => {
    expect(recoveryPlan({ settings: settingsFor() })).toEqual({
      kind: 'compose-pause',
    });
  });

  it('forwards through an evaluator-controlled proxy for a remote Ollama', () => {
    expect(
      recoveryPlan({ settings: settingsFor(REMOTE_URL), proxyUrl: proxy }),
    ).toEqual({
      kind: 'proxy',
      listenHost: DEFAULT_PROXY_BIND,
      listenPort: 11_436,
      target: { host: '192.168.1.50', port: 11_434 },
      gatewayUrl: proxy,
    });
    expect(DEFAULT_PROXY_BIND).toBe('127.0.0.1');
  });

  it('honours the bind address and the remote default HTTP port', () => {
    expect(
      recoveryPlan({
        settings: settingsFor('http://ollama.lan'),
        proxyUrl: proxy + '/',
        bind: '0.0.0.0',
      }),
    ).toMatchObject({
      listenHost: '0.0.0.0',
      target: { host: 'ollama.lan', port: 80 },
      gatewayUrl: proxy,
    });
  });

  it('needs a proxy for a remote Ollama', () => {
    expect(() => recoveryPlan({ settings: settingsFor(REMOTE_URL) })).toThrow(
      /--recovery-proxy/,
    );
  });

  it('refuses a proxy for a local Ollama', () => {
    expect(() =>
      recoveryPlan({ settings: settingsFor(), proxyUrl: proxy }),
    ).toThrow(/remote/);
  });

  it('refuses a proxy to an https Ollama', () => {
    expect(() =>
      recoveryPlan({
        settings: settingsFor('https://ollama.lan'),
        proxyUrl: proxy,
      }),
    ).toThrow(/http/);
  });

  it.each([
    ['nonsense', /not a valid URL/],
    ['ftp://host.docker.internal:11436', /http/],
    ['http://host.docker.internal', /explicit port/],
    ['http://host.docker.internal:11436/api', /base URL/],
    ['http://user:pw@host.docker.internal:11436', /credentials/],
    [REMOTE_URL, /must differ/],
  ])('rejects the proxy URL %s', (proxyUrl, message) => {
    expect(() =>
      recoveryPlan({ settings: settingsFor(REMOTE_URL), proxyUrl }),
    ).toThrow(message);
  });
});
