import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_OLLAMA_MODEL,
  MAX_MODEL_NAME_LENGTH,
  MODEL_DIGEST,
  ollamaBaseUrl,
  ollamaModel,
  ollamaModelDigest,
} from '../../../services/ask/ollama.ts';
import { connectModel } from '../../../services/ask/model.ts';

/** RFC 5737 documentation address: never a real host. */
const FAKE_REMOTE = 'http://192.0.2.10:11434';
const DEFAULT_URL = 'http://127.0.0.1:11435';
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
    expect(ollamaBaseUrl({})).toBe(DEFAULT_URL);
  });

  it.each([
    [FAKE_REMOTE, FAKE_REMOTE],
    [FAKE_REMOTE + '/', FAKE_REMOTE],
    ['https://ollama.example.test', 'https://ollama.example.test'],
    ['https://ollama.example.test:443/', 'https://ollama.example.test'],
    ['HTTP://Dev-PC.lan:11434', 'http://dev-pc.lan:11434'],
    ['http://[2001:db8::10]:11434', 'http://[2001:db8::10]:11434'],
  ])('accepts %s as a base URL', (value, expected) => {
    expect(ollamaBaseUrl({ ASK_OLLAMA_URL: value })).toBe(expected);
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
    expect(() => ollamaBaseUrl({ ASK_OLLAMA_URL: value })).toThrow(
      /ASK_OLLAMA_URL/,
    );
  });

  it('never echoes a rejected value, which may hold credentials', () => {
    try {
      ollamaBaseUrl({ ASK_OLLAMA_URL: 'http://admin:s3cret@192.0.2.10:11434' });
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
          content: JSON.stringify({
            asked: 'x',
            facts: ['spotify-overview'],
            answered: 'yes',
          }),
        },
        total_duration: 1_000_000,
      });
    }),
  );
  return requests;
}

const PINNED = { name: DEFAULT_OLLAMA_MODEL, digest: MODEL_DIGEST };
const connect = (env: Record<string, string>) =>
  connectModel({ ASK_MODEL_RUNTIME: 'ollama', ...env });
const ask = (env: Record<string, string> = {}) =>
  connect(env).answer(
    'Which project used Flask?',
    'en',
    [],
    AbortSignal.timeout(CALL_TIMEOUT_MS),
  );

describe('the gateway’s model on Ollama', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the packaged stack’s loopback and pinned model by default', async () => {
    const requests = stubOllama([PINNED]);
    expect(await ask()).toEqual({
      status: 'answer',
      facts: ['spotify-overview'],
    });
    expect(requests.map(({ url }) => url)).toEqual([
      DEFAULT_URL + '/api/tags',
      DEFAULT_URL + '/api/chat',
    ]);
    expect(requests[1].body).toMatchObject({
      model: DEFAULT_OLLAMA_MODEL,
      options: { num_ctx: 8192, num_thread: 4 },
    });
    expect(connect({})).toMatchObject({
      runtime: 'ollama',
      name: DEFAULT_OLLAMA_MODEL,
    });
  });

  it('sends every request to a remote Ollama', async () => {
    const requests = stubOllama([PINNED]);
    await ask({ ASK_OLLAMA_URL: FAKE_REMOTE + '/' });
    expect(requests.map(({ url }) => url)).toEqual([
      FAKE_REMOTE + '/api/tags',
      FAKE_REMOTE + '/api/chat',
    ]);
  });

  it('requests, checks and reports the configured model', async () => {
    const requests = stubOllama([
      PINNED,
      { name: 'qwen3:4b', digest: OVERRIDE_DIGEST },
    ]);
    await ask({ ...OVERRIDE, ASK_OLLAMA_THREADS: '6' });
    expect(requests[1].body).toMatchObject({
      model: 'qwen3:4b',
      options: { num_thread: 6 },
    });
    expect(connect(OVERRIDE).name).toBe('qwen3:4b');
  });

  it.each([
    ['on', '10m'],
    ['off', '2m'],
  ])('keeps the model loaded with ASK_KEEP_MODEL_WARM=%s', async (on, time) => {
    const requests = stubOllama([PINNED]);
    await ask({ ASK_KEEP_MODEL_WARM: on });
    expect(requests[1].body).toMatchObject({ keep_alive: time });
  });

  it.each([
    ['the wrong digest', {}, { ...PINNED, digest: SMALL_DIGEST }],
    ['another model', OVERRIDE, { name: 'other', digest: OVERRIDE_DIGEST }],
    [
      'an override with the wrong digest',
      OVERRIDE,
      { name: 'qwen3:4b', digest: SMALL_DIGEST },
    ],
    [
      'a model Ollama proxies to the cloud',
      OVERRIDE,
      { name: 'qwen3:4b', digest: OVERRIDE_DIGEST, remote_host: 'cloud.test' },
    ],
  ])('refuses %s', async (_, env, tag) => {
    stubOllama([tag]);
    await expect(ask(env as Record<string, string>)).rejects.toThrow(
      'Pinned local model',
    );
  });

  it.each([
    ['an unpinned override', { ASK_OLLAMA_MODEL: 'qwen3:4b' }, /_DIGEST/],
    ['an invalid model name', { ASK_OLLAMA_MODEL: '' }, /ASK_OLLAMA_MODEL/],
    [
      'an invalid URL',
      { ASK_OLLAMA_URL: 'http://admin:s3cret@192.0.2.10:11434' },
      /ASK_OLLAMA_URL/,
    ],
  ])('does not start with %s', (_, env, message) => {
    expect(() => connect(env as Record<string, string>)).toThrow(message);
  });

  it('reports an unreachable remote as a failure', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(ask({ ASK_OLLAMA_URL: FAKE_REMOTE })).rejects.toThrow(
      'fetch failed',
    );
  });
});
