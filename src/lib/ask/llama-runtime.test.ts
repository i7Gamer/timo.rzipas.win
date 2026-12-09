import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildLlamaRequest,
  chatWithLlama,
  checkLlamaModel,
  DEFAULT_LLAMA_ALIAS,
  DEFAULT_LLAMA_MODEL_SHA256,
  llamaBaseUrl,
  llamaModelAlias,
  llamaToOllamaResponse,
  loadLlamaConfig,
  MAX_ALIAS_LENGTH,
  modelRuntime,
  readLlamaApiKey,
} from '../../../services/ask/llama.ts';
import { facts } from './catalog';

/** RFC 5737 documentation address and a fake key: never real. */
const FAKE_URL = 'http://192.0.2.10:8081';
const FAKE_KEY = 'fake-key-for-tests-only';
const KEY_PATH = '/run/secrets/llama-key';
const OTHER_ALIAS = 'qwen3-4b@sha256-' + 'b'.repeat(64);
const DEADLINE_MS = 1_000;
const MAX_TOKENS = 96;
const SAMPLING = { temperature: 0, seed: 23, maxTokens: MAX_TOKENS };
const FORMAT = { type: 'object', required: ['slots'] };
const MESSAGES = [{ role: 'user', content: 'hi' }];
const env = {
  ASK_LLAMA_URL: FAKE_URL,
  ASK_LLAMA_API_KEY_FILE: KEY_PATH,
};
const readKey = () => FAKE_KEY + '\n';

describe('ASK_MODEL_RUNTIME', () => {
  it.each([
    [{}, 'llama-server'],
    [{ ASK_MODEL_RUNTIME: '' }, 'llama-server'],
    [{ ASK_MODEL_RUNTIME: 'ollama' }, 'ollama'],
    [{ ASK_MODEL_RUNTIME: 'llama-server' }, 'llama-server'],
  ])('reads %j as %s', (settings, runtime) => {
    expect(modelRuntime(settings)).toBe(runtime);
  });

  it.each(['llama', 'LLAMA-SERVER', ' ollama', 'vllm'])('rejects %j', (v) => {
    expect(() => modelRuntime({ ASK_MODEL_RUNTIME: v })).toThrow(
      /ASK_MODEL_RUNTIME/,
    );
  });
});

describe('ASK_LLAMA_URL', () => {
  it('is required', () => {
    expect(() => llamaBaseUrl({})).toThrow(/ASK_LLAMA_URL is required/);
  });

  it.each([
    [FAKE_URL, FAKE_URL],
    [FAKE_URL + '/', FAKE_URL],
    ['https://llama.example.test', 'https://llama.example.test'],
  ])('accepts %s', (value, expected) => {
    expect(llamaBaseUrl({ ASK_LLAMA_URL: value })).toBe(expected);
  });

  it.each([
    ['empty', ''],
    ['not a URL', 'dev-pc:8081'],
    ['ftp', 'ftp://192.0.2.10:8081'],
    ['credentials', 'http://admin:s3cret@192.0.2.10:8081'],
    ['a path', FAKE_URL + '/v1'],
    ['a query', FAKE_URL + '/?a=1'],
    ['a fragment', FAKE_URL + '/#x'],
    ['whitespace', ' ' + FAKE_URL],
  ])('rejects %s without echoing it', (_, value) => {
    try {
      llamaBaseUrl({ ASK_LLAMA_URL: value });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toMatch(/ASK_LLAMA_URL/);
      expect(String(error)).not.toMatch(/s3cret|admin/);
    }
  });
});

describe('ASK_LLAMA_MODEL_ALIAS', () => {
  it('pins the SHA-256 of the reviewed GGUF by default', () => {
    expect(DEFAULT_LLAMA_MODEL_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(DEFAULT_LLAMA_MODEL_SHA256).toBe(
      '370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c',
    );
    expect(DEFAULT_LLAMA_ALIAS).toBe(
      'gemma4-e4b@sha256-370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c',
    );
    expect(llamaModelAlias({})).toBe(DEFAULT_LLAMA_ALIAS);
    expect(llamaModelAlias({ ASK_LLAMA_MODEL_ALIAS: '' })).toBe(
      DEFAULT_LLAMA_ALIAS,
    );
  });

  it('is plain ASCII, built from the SHA-256 constant', () => {
    expect(DEFAULT_LLAMA_ALIAS).toMatch(/^[!-~]+$/);
    expect(DEFAULT_LLAMA_ALIAS).toBe(
      'gemma4-e4b@sha256-' + DEFAULT_LLAMA_MODEL_SHA256,
    );
  });

  it('accepts an override', () => {
    expect(llamaModelAlias({ ASK_LLAMA_MODEL_ALIAS: OTHER_ALIAS })).toBe(
      OTHER_ALIAS,
    );
  });

  it.each([
    ['whitespace', 'qwen3 1.7b'],
    ['a newline', 'qwen3\n'],
    ['a full-width at sign', 'qwen3-1.7b＠sha256-' + 'a'.repeat(64)],
    ['a non-ASCII letter', 'qwen3-ä'],
    ['DEL', 'qwen3\x7f'],
    ['a control character', 'qwen3\u0000'],
    ['too long', 'a'.repeat(MAX_ALIAS_LENGTH + 1)],
  ])('rejects an alias with %s', (_, value) => {
    expect(() => llamaModelAlias({ ASK_LLAMA_MODEL_ALIAS: value })).toThrow(
      /ASK_LLAMA_MODEL_ALIAS/,
    );
  });
});

describe('ASK_LLAMA_API_KEY_FILE', () => {
  it('reads and trims the key', () => {
    const read = vi.fn(readKey);
    expect(readLlamaApiKey(env, read)).toBe(FAKE_KEY);
    expect(read).toHaveBeenCalledExactlyOnceWith(KEY_PATH);
  });

  it.each([{}, { ASK_LLAMA_API_KEY_FILE: '' }])('is required: %j', (value) => {
    expect(() => readLlamaApiKey(value, readKey)).toThrow(/is required/);
  });

  it('fails for a missing file without quoting the reader error', () => {
    const read = () => {
      throw new Error(`ENOENT ${FAKE_KEY}`);
    };
    try {
      readLlamaApiKey(env, read);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toMatch(/cannot be read/);
      expect(String(error)).not.toContain(FAKE_KEY);
    }
  });

  it.each(['', '  \r\n'])('fails for an empty file %j', (text) => {
    expect(() => readLlamaApiKey(env, () => text)).toThrow(/is empty/);
  });
});

describe('loadLlamaConfig', () => {
  it('combines the settings and keeps the key out of the object', () => {
    const config = loadLlamaConfig(env, readKey);
    expect(config.url).toBe(FAKE_URL);
    expect(config.alias).toBe(DEFAULT_LLAMA_ALIAS);
    expect(config.headers()).toEqual({ Authorization: `Bearer ${FAKE_KEY}` });
    expect(JSON.stringify(config)).not.toContain(FAKE_KEY);
    expect(String(Object.values(config))).not.toContain(FAKE_KEY);
  });

  it.each([
    ['URL', { ASK_LLAMA_API_KEY_FILE: KEY_PATH }],
    ['key file', { ASK_LLAMA_URL: FAKE_URL }],
  ])('fails without the %s', (_, partial) => {
    expect(() => loadLlamaConfig(partial, readKey)).toThrow(/ASK_LLAMA_/);
  });
});

describe('request translation', () => {
  it('maps the gateway request onto /v1/chat/completions', () => {
    expect(
      buildLlamaRequest(DEFAULT_LLAMA_ALIAS, MESSAGES, FORMAT, SAMPLING),
    ).toEqual({
      model: DEFAULT_LLAMA_ALIAS,
      stream: false,
      temperature: 0,
      seed: 23,
      max_tokens: MAX_TOKENS,
      cache_prompt: true,
      chat_template_kwargs: { enable_thinking: false },
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'selection', strict: true, schema: FORMAT },
      },
      messages: MESSAGES,
    });
  });

  it('rewrites a completion as an Ollama reply with timings', () => {
    expect(
      llamaToOllamaResponse({
        choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 11 },
        timings: { prompt_ms: 400.4, predicted_ms: 100 },
      }),
    ).toEqual({
      done: true,
      done_reason: 'stop',
      message: { role: 'assistant', content: '{}' },
      total_duration: 500_400_000,
      load_duration: 0,
      prompt_eval_duration: 400_400_000,
      eval_duration: 100_000_000,
      prompt_eval_count: 120,
      eval_count: 11,
    });
  });

  it('treats missing or odd usage and timings as zero', () => {
    const reply = llamaToOllamaResponse({
      choices: [{ message: { content: '{}' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 'x' },
      timings: null,
    });
    expect(reply).toMatchObject({
      done_reason: 'length',
      total_duration: 0,
      prompt_eval_count: 0,
      eval_count: 0,
    });
  });

  it.each(['reasoning_content', 'reasoning'])(
    'rejects a valid reply that carries nonempty %s without echoing it',
    (field) => {
      const secret = 'private chain of thought';
      let message = '';
      try {
        llamaToOllamaResponse({
          choices: [
            {
              message: { content: '{}', [field]: secret },
              finish_reason: 'stop',
            },
          ],
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('Local model returned reasoning');
      expect(message).not.toContain(secret);
    },
  );

  it.each([
    ['empty', ''],
    ['blank', '  \n'],
    ['absent', undefined],
    ['null', null],
  ])('accepts a reply whose reasoning is %s', (_, reasoning) => {
    expect(() =>
      llamaToOllamaResponse({
        choices: [
          {
            message: { content: '{}', reasoning_content: reasoning },
            finish_reason: 'stop',
          },
        ],
      }),
    ).not.toThrow();
  });

  it.each([
    ['null', null],
    ['no choices', {}],
    ['empty choices', { choices: [] }],
    ['no message', { choices: [{ finish_reason: 'stop' }] }],
    [
      'non-string content',
      { choices: [{ message: { content: 1 }, finish_reason: 'stop' }] },
    ],
    ['no finish reason', { choices: [{ message: { content: '{}' } }] }],
  ])('rejects a reply with %s', (_, reply) => {
    expect(() => llamaToOllamaResponse(reply)).toThrow(
      'Invalid local model response',
    );
  });
});

/** Stubs llama-server: /v1/models and /v1/chat/completions. */
function stubLlama({
  ids = [DEFAULT_LLAMA_ALIAS],
  modelsStatus = 200,
  chat = { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] },
  chatStatus = 200,
}: {
  ids?: string[];
  modelsStatus?: number;
  chat?: unknown;
  chatStatus?: number;
} = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input).endsWith('/v1/models'))
        return modelsStatus === 200
          ? Response.json({ data: ids.map((id) => ({ id })) })
          : new Response('no', { status: modelsStatus });
      return Response.json(chat, { status: chatStatus });
    }),
  );
  return calls;
}

describe('llama-server calls', () => {
  const config = loadLlamaConfig(env, readKey);
  const signal = () => AbortSignal.timeout(DEADLINE_MS);
  afterEach(() => vi.unstubAllGlobals());

  it('accepts a listed alias and sends the key as a bearer token', async () => {
    const calls = stubLlama({ ids: ['other', DEFAULT_LLAMA_ALIAS] });
    await checkLlamaModel(config, signal());
    expect(calls[0].url).toBe(FAKE_URL + '/v1/models');
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBe(
      `Bearer ${FAKE_KEY}`,
    );
  });

  it.each([
    ['missing', []],
    ['different', [OTHER_ALIAS]],
    ['a prefix of it', [DEFAULT_LLAMA_ALIAS.slice(0, -1)]],
  ])('rejects an alias that is %s', async (_, ids) => {
    stubLlama({ ids });
    await expect(checkLlamaModel(config, signal())).rejects.toThrow(
      'Pinned local model unavailable',
    );
  });

  it('rejects a malformed catalogue', async () => {
    stubLlama({ ids: undefined });
    vi.stubGlobal('fetch', async () => Response.json({ data: 'no' }));
    await expect(checkLlamaModel(config, signal())).rejects.toThrow(
      'Pinned local model unavailable',
    );
  });

  it('rejects a catalogue error', async () => {
    stubLlama({ modelsStatus: 401 });
    await expect(checkLlamaModel(config, signal())).rejects.toThrow(
      'catalogue unavailable',
    );
  });

  it('checks the alias, then posts the request with the key', async () => {
    const calls = stubLlama();
    const reply = await chatWithLlama(
      config,
      MESSAGES,
      FORMAT,
      signal(),
      SAMPLING,
    );
    expect(reply.message.content).toBe('{}');
    expect(calls.map(({ url }) => url)).toEqual([
      FAKE_URL + '/v1/models',
      FAKE_URL + '/v1/chat/completions',
    ]);
    const init = calls[1].init!;
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${FAKE_KEY}`);
    expect(headers.get('content-type')).toBe('application/json');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body))).toEqual(
      buildLlamaRequest(DEFAULT_LLAMA_ALIAS, MESSAGES, FORMAT, SAMPLING),
    );
    expect(String(init.body)).not.toContain(FAKE_KEY);
  });

  it('does not chat when the alias check fails', async () => {
    const calls = stubLlama({ ids: [OTHER_ALIAS] });
    await expect(
      chatWithLlama(config, MESSAGES, FORMAT, signal(), SAMPLING),
    ).rejects.toThrow('Pinned local model');
    expect(calls).toHaveLength(1);
  });

  it('maps an HTTP error like an Ollama failure', async () => {
    stubLlama({ chatStatus: 500, chat: { error: FAKE_KEY } });
    const failure = chatWithLlama(config, MESSAGES, FORMAT, signal(), SAMPLING);
    await expect(failure).rejects.toThrow('Local model unavailable');
    await failure.catch((error) =>
      expect(String(error)).not.toContain(FAKE_KEY),
    );
  });

  it('rejects a reply without a completion', async () => {
    stubLlama({ chat: { choices: [] } });
    await expect(
      chatWithLlama(config, MESSAGES, FORMAT, signal(), SAMPLING),
    ).rejects.toThrow('Invalid local model response');
  });

  it('rejects when the deadline passes', async () => {
    vi.stubGlobal(
      'fetch',
      (_: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal!.reason),
          ),
        ),
    );
    await expect(
      chatWithLlama(
        config,
        MESSAGES,
        FORMAT,
        AbortSignal.timeout(10),
        SAMPLING,
      ),
    ).rejects.toThrow();
  });
});

describe('selector on llama-server', () => {
  const start = async (settings: Record<string, string>) => {
    vi.resetModules();
    // Start from the real default: the test config's runtime is Ollama.
    vi.stubEnv('ASK_MODEL_RUNTIME', undefined);
    for (const [name, value] of Object.entries(settings))
      vi.stubEnv(name, value);
    return import('../../../services/ask/ollama.ts');
  };
  const candidates = facts.filter(({ id }) =>
    ['spotify-python', 'spotify-rewrite'].includes(id),
  );
  const keyDirectory = mkdtempSync(join(tmpdir(), 'llama-key-'));
  const keyFile = join(keyDirectory, 'key');
  writeFileSync(keyFile, readKey());
  afterAll(() => rmSync(keyDirectory, { recursive: true }));
  const llamaEnv = {
    ASK_MODEL_RUNTIME: 'llama-server',
    ASK_LLAMA_URL: FAKE_URL,
    ASK_LLAMA_API_KEY_FILE: keyFile,
  };
  const ask = (module: Awaited<ReturnType<typeof start>>) =>
    module.selectWithOllama(
      'Which project used Flask?',
      'en',
      candidates,
      AbortSignal.timeout(DEADLINE_MS),
    );
  const reply = (slots: number[]) => ({
    choices: [
      {
        message: { content: JSON.stringify({ slots, incomplete: false }) },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 11 },
    timings: { prompt_ms: 400, predicted_ms: 100 },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('serves from Ollama only when ASK_MODEL_RUNTIME=ollama says so', async () => {
    const module = await start({ ASK_MODEL_RUNTIME: 'ollama' });
    expect(module.RUNTIME).toBe('ollama');
    expect(module.MODEL).toBe(module.DEFAULT_OLLAMA_MODEL);
    expect(module.SELECTOR_DIGEST).toBe(module.MODEL_DIGEST);
  });

  it('defaults to llama-server', async () => {
    const module = await start({
      ASK_LLAMA_URL: FAKE_URL,
      ASK_LLAMA_API_KEY_FILE: keyFile,
    });
    expect(module.RUNTIME).toBe('llama-server');
    expect(module.MODEL).toBe(DEFAULT_LLAMA_ALIAS);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])(
    'fails closed when the runtime is %s and llama-server is not configured',
    async (_, runtime) => {
      // Never a silent switch to the local Ollama, which would answer 200.
      const settings: Record<string, string> =
        runtime === undefined ? {} : { ASK_MODEL_RUNTIME: runtime };
      await expect(start(settings)).rejects.toThrow(
        /ASK_LLAMA_URL is required/,
      );
    },
  );

  it('names the key file when only that is missing', async () => {
    await expect(start({ ASK_LLAMA_URL: FAKE_URL })).rejects.toThrow(
      /ASK_LLAMA_API_KEY_FILE is required/,
    );
  });

  it('does not start Ollama from stray Ollama settings', async () => {
    await expect(
      start({ ASK_OLLAMA_URL: 'http://192.0.2.10:11434' }),
    ).rejects.toThrow(/ASK_LLAMA_URL/);
  });

  it('stops the gateway before it listens', async () => {
    // server.ts imports ollama.ts, so the same error ends a gateway process.
    vi.resetModules();
    vi.stubEnv('ASK_MODEL_RUNTIME', undefined);
    await expect(import('../../../services/ask/server.ts')).rejects.toThrow(
      /ASK_LLAMA_URL is required/,
    );
  });

  it('refuses to start with an unknown runtime', async () => {
    await expect(start({ ASK_MODEL_RUNTIME: 'vllm' })).rejects.toThrow(
      /ASK_MODEL_RUNTIME/,
    );
  });

  it.each([
    ['URL', { ASK_LLAMA_API_KEY_FILE: KEY_PATH }],
    ['key file', { ASK_LLAMA_URL: FAKE_URL }],
    [
      'readable key file',
      { ASK_LLAMA_URL: FAKE_URL, ASK_LLAMA_API_KEY_FILE: '/missing/key' },
    ],
  ])('refuses to start without the %s', async (_, partial) => {
    await expect(
      start({ ASK_MODEL_RUNTIME: 'llama-server', ...partial }),
    ).rejects.toThrow(/ASK_LLAMA_/);
  });

  it('selects through llama-server and names the alias and runtime', async () => {
    const module = await start(llamaEnv);
    const calls = stubLlama({ chat: reply([1]) });
    const listener = vi.fn();
    module.setOllamaCallListener(listener);
    expect(await ask(module)).toEqual({ slots: [1], status: 'answer' });
    expect(module.RUNTIME).toBe('llama-server');
    expect(module.MODEL).toBe(DEFAULT_LLAMA_ALIAS);
    expect(calls.map(({ url }) => url)).toEqual([
      FAKE_URL + '/v1/models',
      FAKE_URL + '/v1/chat/completions',
    ]);
    const body = JSON.parse(String(calls[1].init?.body));
    expect(body).toMatchObject({
      model: DEFAULT_LLAMA_ALIAS,
      max_tokens: MAX_TOKENS,
      temperature: 0,
      seed: 23,
    });
    expect(body.response_format.json_schema.schema.required).toEqual([
      'slots',
      'incomplete',
    ]);
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        runtime: 'llama-server',
        model: DEFAULT_LLAMA_ALIAS,
        totalMs: 500,
        loadMs: 0,
        promptMs: 400,
        generationMs: 100,
        promptTokens: 120,
        outputTokens: 11,
      }),
    );
  });

  it('logs the runtime in timings and never the key', async () => {
    const module = await start({ ...llamaEnv, ASK_TIMINGS: 'on' });
    stubLlama({ chat: reply([1]) });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await ask(module);
      const line = String(log.mock.calls[0][0]);
      expect(JSON.parse(line)).toMatchObject({
        event: 'ask-ollama-timing',
        runtime: 'llama-server',
        model: DEFAULT_LLAMA_ALIAS,
      });
      expect(line).not.toContain(FAKE_KEY);
    } finally {
      log.mockRestore();
    }
  });

  it('ignores ASK_KEEP_MODEL_WARM, since llama-server never unloads', async () => {
    const module = await start({ ...llamaEnv, ASK_KEEP_MODEL_WARM: 'on' });
    const calls = stubLlama({ chat: reply([1]) });
    await ask(module);
    expect(JSON.parse(String(calls[1].init?.body))).not.toHaveProperty(
      'keep_alive',
    );
  });

  it('applies the same decision validation', async () => {
    const module = await start(llamaEnv);
    stubLlama({
      chat: {
        choices: [
          { message: { content: '{"slots":[1]}' }, finish_reason: 'stop' },
        ],
      },
    });
    expect(await ask(module)).toBeNull();
  });

  it('fails on a truncated reply like Ollama', async () => {
    const module = await start(llamaEnv);
    const truncated = reply([1]);
    truncated.choices[0].finish_reason = 'length';
    stubLlama({ chat: truncated });
    await expect(ask(module)).rejects.toThrow('Invalid local model response');
  });

  it('fails on an HTTP error and an unpinned alias', async () => {
    const module = await start(llamaEnv);
    stubLlama({ chatStatus: 503 });
    await expect(ask(module)).rejects.toThrow('Local model unavailable');
    stubLlama({ ids: [OTHER_ALIAS] });
    await expect(ask(module)).rejects.toThrow('Pinned local model');
  });

  it('has no second model for summaries', async () => {
    const module = await start(llamaEnv);
    const calls = stubLlama();
    await expect(
      module.summarizeWithOllama(
        'en',
        [{ id: 'a', text: 'a', sourceId: 'a' }] as never,
        AbortSignal.timeout(DEADLINE_MS),
      ),
    ).rejects.toThrow('Local model unavailable');
    expect(calls).toHaveLength(0);
  });

  it('warms up through llama-server', async () => {
    const module = await start(llamaEnv);
    const calls = stubLlama({ chat: reply([1]) });
    await module.warmSelector(AbortSignal.timeout(DEADLINE_MS));
    expect(calls).toHaveLength(2);
  });
});

describe('deployment files', () => {
  const root = join(import.meta.dirname, '../../..');
  it('ships the Ollama-equivalent chat template', () => {
    const template = readFileSync(
      join(root, 'deploy/llama/qwen3-1.7b-ollama.jinja'),
      'utf8',
    );
    expect(template).toContain('last_user');
  });

  it('passes every setting through Compose', () => {
    const compose = readFileSync(
      join(root, 'deploy/docker-compose.ask-remote.yml'),
      'utf8',
    );
    for (const name of [
      'ASK_MODEL_RUNTIME',
      'ASK_LLAMA_URL',
      'ASK_LLAMA_MODEL_ALIAS',
      'ASK_LLAMA_API_KEY_FILE',
      'target: /run/secrets/llama-key',
      'read_only: true',
    ])
      expect(compose).toContain(name);
    // The key itself is never an environment value.
    expect(compose).not.toMatch(/ASK_LLAMA_API_KEY:/);
  });

  const read = (file: string) => readFileSync(join(root, file), 'utf8');

  it.each([
    [
      'deploy/docker-compose.ask-remote.yml',
      '${ASK_MODEL_RUNTIME:-llama-server}',
    ],
    [
      'deploy/docker-compose.ask-public.example.yml',
      'ASK_MODEL_RUNTIME: llama-server',
    ],
    ['deploy/docker-compose.ask.yml', 'ASK_MODEL_RUNTIME: ollama'],
  ])('%s sets its runtime explicitly', (file, setting) => {
    expect(read(file)).toContain(setting);
  });
});
