import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_OLLAMA_MODEL,
  MAX_MODEL_NAME_LENGTH,
  MODEL_DIGEST,
  ollamaBaseUrl,
  ollamaModel,
  ollamaModelDigest,
} from '../../../services/ask/ollama.ts';
import { facts } from './catalog';

/** RFC 5737 documentation address: never a real host. */
const FAKE_REMOTE = 'http://192.0.2.10:11434';
const DEFAULT_URL = 'http://127.0.0.1:11435';
const GRANITE_URL = 'http://127.0.0.1:11436';
const SMALL_DIGEST = 'a'.repeat(64);
const OVERRIDE_DIGEST = 'b'.repeat(64);
/** Settings for a pinned override model. */
const OVERRIDE = {
  ASK_OLLAMA_MODEL: 'qwen3:4b',
  ASK_OLLAMA_MODEL_DIGEST: OVERRIDE_DIGEST,
};
const CALL_TIMEOUT_MS = 1_000;

describe('ASK_OLLAMA_URL', () => {
  it('defaults to the loopback Ollama of the packaged profile', () => {
    expect(ollamaBaseUrl({}, DEFAULT_URL)).toBe(DEFAULT_URL);
  });

  it.each([
    [FAKE_REMOTE, FAKE_REMOTE],
    [FAKE_REMOTE + '/', FAKE_REMOTE],
    ['https://ollama.example.test', 'https://ollama.example.test'],
    ['https://ollama.example.test:443/', 'https://ollama.example.test'],
    ['HTTP://Dev-PC.lan:11434', 'http://dev-pc.lan:11434'],
    ['http://[2001:db8::10]:11434', 'http://[2001:db8::10]:11434'],
  ])('accepts %s as a base URL', (value, expected) => {
    expect(ollamaBaseUrl({ ASK_OLLAMA_URL: value }, DEFAULT_URL)).toBe(
      expected,
    );
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['not a URL', 'dev-pc:11434'],
    ['a bare word', 'localhost'],
    ['ftp', 'ftp://192.0.2.10:11434'],
    ['a websocket', 'ws://192.0.2.10:11434'],
    ['a user name', 'http://admin@192.0.2.10:11434'],
    ['credentials', 'http://admin:s3cret@192.0.2.10:11434'],
    ['a path', FAKE_REMOTE + '/api'],
    ['a query', FAKE_REMOTE + '/?debug=1'],
    ['an empty query', FAKE_REMOTE + '?'],
    ['a fragment', FAKE_REMOTE + '/#top'],
    ['an empty fragment', FAKE_REMOTE + '#'],
    ['surrounding whitespace', ' ' + FAKE_REMOTE],
  ])('rejects %s', (_, value) => {
    expect(() => ollamaBaseUrl({ ASK_OLLAMA_URL: value }, DEFAULT_URL)).toThrow(
      /ASK_OLLAMA_URL/,
    );
  });

  it('never echoes a rejected value, which may hold credentials', () => {
    try {
      ollamaBaseUrl(
        { ASK_OLLAMA_URL: 'http://admin:s3cret@192.0.2.10:11434' },
        DEFAULT_URL,
      );
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toMatch(/s3cret|admin/);
    }
  });
});

describe('ASK_OLLAMA_MODEL', () => {
  it('defaults to the pinned Qwen3 1.7B', () => {
    expect(DEFAULT_OLLAMA_MODEL).toBe('qwen3:1.7b');
    expect(ollamaModel({})).toBe(DEFAULT_OLLAMA_MODEL);
  });

  it.each([
    'qwen3:4b',
    'qwen3:4b-instruct-2507-q4_K_M',
    'hf.co/org/model-GGUF:Q4_K_M',
    'llama3',
    'a'.repeat(MAX_MODEL_NAME_LENGTH),
  ])('accepts %s', (value) => {
    expect(ollamaModel({ ASK_OLLAMA_MODEL: value })).toBe(value);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['containing a space', 'qwen3 4b'],
    ['with surrounding whitespace', ' qwen3:4b'],
    ['with a trailing newline', 'qwen3:4b\n'],
    ['starting with a colon', ':4b'],
    ['starting with a dash', '-qwen3'],
    ['with quotes', '"qwen3:4b"'],
    ['with a shell character', 'qwen3;rm'],
    ['too long', 'a'.repeat(MAX_MODEL_NAME_LENGTH + 1)],
  ])('rejects a name %s', (_, value) => {
    expect(() => ollamaModel({ ASK_OLLAMA_MODEL: value })).toThrow(
      /ASK_OLLAMA_MODEL/,
    );
  });
});

describe('ASK_OLLAMA_MODEL_DIGEST', () => {
  const digestFor = (model: string, digest?: string) =>
    ollamaModelDigest({ ASK_OLLAMA_MODEL_DIGEST: digest }, model);

  it.each([undefined, '', MODEL_DIGEST])(
    'pins the reviewed digest of the default model (%j)',
    (digest) => {
      expect(digestFor(DEFAULT_OLLAMA_MODEL, digest)).toBe(MODEL_DIGEST);
    },
  );

  it('refuses another digest for the default model', () => {
    expect(() => digestFor(DEFAULT_OLLAMA_MODEL, OVERRIDE_DIGEST)).toThrow(
      /ASK_OLLAMA_MODEL_DIGEST/,
    );
  });

  it('reads the pin of an override model', () => {
    expect(digestFor('qwen3:4b', OVERRIDE_DIGEST)).toBe(OVERRIDE_DIGEST);
  });

  it.each([undefined, ''])(
    'requires a pin for an override model (%j)',
    (digest) => {
      expect(() => digestFor('qwen3:4b', digest)).toThrow(
        /ASK_OLLAMA_MODEL_DIGEST/,
      );
    },
  );

  it.each([
    ['too short', 'b'.repeat(63)],
    ['too long', 'b'.repeat(65)],
    ['with a prefix', 'sha256:' + OVERRIDE_DIGEST],
    ['uppercase', OVERRIDE_DIGEST.toUpperCase()],
    ['not hex', 'g'.repeat(64)],
    ['with whitespace', ' ' + OVERRIDE_DIGEST],
  ])('rejects a digest %s without quoting it', (_, digest) => {
    let message = '';
    try {
      digestFor('qwen3:4b', digest);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^ASK_OLLAMA_MODEL_DIGEST /);
    expect(message).not.toContain(digest.trim());
  });
});

type Tag = Record<string, unknown>;

/** Stubs fetch as an Ollama that lists `tags` and records each request. */
function stubOllama(tags: Tag[]) {
  const requests: { url: string; body?: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.endsWith('/api/tags')) return Response.json({ models: tags });
      return Response.json({
        done: true,
        done_reason: 'stop',
        message: {
          content: JSON.stringify({ slots: [1], incomplete: false }),
        },
        total_duration: 1_000_000,
      });
    }),
  );
  return requests;
}

/** Loads a fresh gateway module, so settings are read at its startup. */
async function startup(env: Record<string, string>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return import('../../../services/ask/ollama.ts');
}

const select = (module: Awaited<ReturnType<typeof startup>>) =>
  module.selectWithOllama(
    'Which project used Flask?',
    'en',
    facts.filter(({ id }) => id === 'spotify-python'),
    AbortSignal.timeout(CALL_TIMEOUT_MS),
  );

describe('configured Ollama at startup', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('keeps today’s local defaults', async () => {
    const module = await startup({});
    expect(module.OLLAMA_URL).toBe(DEFAULT_URL);
    expect(module.MODEL).toBe('qwen3:1.7b');
    const requests = stubOllama([
      { name: module.MODEL, digest: module.MODEL_DIGEST },
    ]);
    await select(module);
    expect(requests.map(({ url }) => url)).toEqual([
      DEFAULT_URL + '/api/tags',
      DEFAULT_URL + '/api/chat',
    ]);
    expect(requests[1].body).toMatchObject({ model: 'qwen3:1.7b' });
  });

  it('keeps the Granite profile’s own Ollama port by default', async () => {
    const module = await startup({ ASK_GRANITE: 'local' });
    expect(module.OLLAMA_URL).toBe(GRANITE_URL);
  });

  it('sends every request to a remote Ollama', async () => {
    const module = await startup({ ASK_OLLAMA_URL: FAKE_REMOTE + '/' });
    expect(module.OLLAMA_URL).toBe(FAKE_REMOTE);
    const requests = stubOllama([
      { name: module.MODEL, digest: module.MODEL_DIGEST },
    ]);
    await select(module);
    expect(requests.map(({ url }) => url)).toEqual([
      FAKE_REMOTE + '/api/tags',
      FAKE_REMOTE + '/api/chat',
    ]);
  });

  it('requests, checks and reports the configured model', async () => {
    const module = await startup({ ASK_OLLAMA_URL: FAKE_REMOTE, ...OVERRIDE });
    expect(module.MODEL).toBe('qwen3:4b');
    const requests = stubOllama([
      { name: 'qwen3:1.7b', digest: module.MODEL_DIGEST },
      { name: 'qwen3:4b', digest: OVERRIDE_DIGEST },
    ]);
    const listener = vi.fn();
    module.setOllamaCallListener(listener);
    expect(await select(module)).toEqual({ slots: [1], status: 'answer' });
    expect(requests[1].body).toMatchObject({ model: 'qwen3:4b' });
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ model: 'qwen3:4b' }),
    );
  });

  it('logs the configured model in timings', async () => {
    const module = await startup({ ...OVERRIDE, ASK_TIMINGS: 'on' });
    stubOllama([{ name: 'qwen3:4b', digest: OVERRIDE_DIGEST }]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await select(module);
      expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
        event: 'ask-ollama-timing',
        model: 'qwen3:4b',
      });
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    ['on', '10m'],
    ['off', '2m'],
  ])(
    'applies ASK_KEEP_MODEL_WARM=%s to the configured model',
    async (keepWarm, keepAlive) => {
      const module = await startup({
        ...OVERRIDE,
        ASK_KEEP_MODEL_WARM: keepWarm,
      });
      const requests = stubOllama([
        { name: 'qwen3:4b', digest: OVERRIDE_DIGEST },
      ]);
      await select(module);
      expect(requests[1].body).toMatchObject({ keep_alive: keepAlive });
    },
  );

  it('still pins the digest of the default model', async () => {
    const module = await startup({ ASK_OLLAMA_URL: FAKE_REMOTE });
    stubOllama([{ name: module.MODEL, digest: SMALL_DIGEST }]);
    await expect(select(module)).rejects.toThrow('Pinned local model');
  });

  it('needs the override model’s name to be present', async () => {
    const module = await startup(OVERRIDE);
    stubOllama([{ name: 'qwen3:1.7b', digest: OVERRIDE_DIGEST }]);
    await expect(select(module)).rejects.toThrow('Pinned local model');
  });

  it('pins the digest of an override model', async () => {
    const module = await startup(OVERRIDE);
    stubOllama([{ name: 'qwen3:4b', digest: SMALL_DIGEST }]);
    await expect(select(module)).rejects.toThrow('Pinned local model');
  });

  it('refuses to start with an unpinned override model', async () => {
    await expect(startup({ ASK_OLLAMA_MODEL: 'qwen3:4b' })).rejects.toThrow(
      /ASK_OLLAMA_MODEL_DIGEST/,
    );
  });

  it('refuses a configured model that Ollama proxies to the cloud', async () => {
    const module = await startup(OVERRIDE);
    stubOllama([
      { name: 'qwen3:4b', digest: OVERRIDE_DIGEST, remote_host: 'cloud.test' },
    ]);
    await expect(select(module)).rejects.toThrow('Pinned local model');
  });

  it('fails startup on an invalid URL', async () => {
    await expect(
      startup({ ASK_OLLAMA_URL: 'http://admin:s3cret@192.0.2.10:11434' }),
    ).rejects.toThrow(/ASK_OLLAMA_URL/);
  });

  it('fails startup on an invalid model name', async () => {
    await expect(startup({ ASK_OLLAMA_MODEL: '' })).rejects.toThrow(
      /ASK_OLLAMA_MODEL/,
    );
  });

  it('reports an unreachable remote as a failed selection', async () => {
    const module = await startup({ ASK_OLLAMA_URL: FAKE_REMOTE });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    await expect(select(module)).rejects.toThrow('fetch failed');
  });
});
