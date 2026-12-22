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
  parseLlamaReply,
  loadLlamaConfig,
  MAX_ALIAS_LENGTH,
  modelRuntime,
  readLlamaApiKey,
} from '../../../services/ask/llama.ts';
import { systemPrompt } from '../../../services/ask/answer.ts';
import { connectModel, CONTEXT_TOKENS } from '../../../services/ask/model.ts';

/** RFC 5737 documentation address and a fake key: never real. */
const FAKE_URL = 'http://192.0.2.10:8081';
const FAKE_KEY = 'fake-key-for-tests-only';
const KEY_PATH = '/run/secrets/llama-key';
const OTHER_ALIAS = 'qwen3-4b@sha256-' + 'b'.repeat(64);
const DEADLINE_MS = 1_000;
const MAX_TOKENS = 160;
const SAMPLING = {
  temperature: 0,
  seed: 23,
  maxTokens: MAX_TOKENS,
  contextTokens: 8192,
};
const FORMAT = { type: 'object', required: ['facts'] };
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
        json_schema: { name: 'answer', strict: true, schema: FORMAT },
      },
      messages: MESSAGES,
    });
  });

  it('reads the text and timings of a completion', () => {
    expect(
      parseLlamaReply({
        choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3800, completion_tokens: 11 },
        timings: { prompt_n: 12, prompt_ms: 400.4, predicted_ms: 100 },
      }),
    ).toEqual({
      content: '{}',
      finishReason: 'stop',
      promptMs: 400,
      generationMs: 100,
      // Only what was read, not the cached catalogue.
      promptTokens: 12,
      outputTokens: 11,
    });
  });

  it('treats missing or odd usage and timings as zero', () => {
    const reply = parseLlamaReply({
      choices: [{ message: { content: '{}' }, finish_reason: 'length' }],
      usage: { completion_tokens: 'x' },
      timings: null,
    });
    expect(reply).toMatchObject({
      finishReason: 'length',
      promptMs: 0,
      generationMs: 0,
      outputTokens: 0,
    });
  });

  it.each(['reasoning_content', 'reasoning'])(
    'rejects a valid reply that carries nonempty %s without echoing it',
    (field) => {
      const secret = 'private chain of thought';
      let message = '';
      try {
        parseLlamaReply({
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
      parseLlamaReply({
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
    expect(() => parseLlamaReply(reply)).toThrow(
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
    expect(reply.content).toBe('{}');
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

describe('the gateway’s model on llama-server', () => {
  const keyDirectory = mkdtempSync(join(tmpdir(), 'llama-key-'));
  const keyFile = join(keyDirectory, 'key');
  writeFileSync(keyFile, readKey());
  afterAll(() => rmSync(keyDirectory, { recursive: true }));
  const llamaEnv = {
    ASK_LLAMA_URL: FAKE_URL,
    ASK_LLAMA_API_KEY_FILE: keyFile,
  };
  const ask = (settings: Record<string, string | undefined> = {}) =>
    connectModel({ ...llamaEnv, ...settings }).answer(
      'Which project used Flask?',
      'en',
      [],
      AbortSignal.timeout(DEADLINE_MS),
    );
  const reply = (facts: string[], finish_reason = 'stop') => ({
    choices: [
      {
        message: {
          content: JSON.stringify({ asked: 'x', facts, answered: 'yes' }),
        },
        finish_reason,
      },
    ],
    usage: { prompt_tokens: 3800, completion_tokens: 11 },
    timings: { prompt_n: 12, prompt_ms: 400, predicted_ms: 100 },
  });
  const flask = reply(['spotify-overview']);

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is the default runtime', () => {
    expect(connectModel(llamaEnv)).toMatchObject({
      runtime: 'llama-server',
      name: DEFAULT_LLAMA_ALIAS,
    });
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])(
    'fails closed when the runtime is %s and llama-server is not configured',
    (_, runtime) => {
      // Never a silent switch to a local Ollama, which would answer 200.
      expect(() => connectModel({ ASK_MODEL_RUNTIME: runtime })).toThrow(
        /ASK_LLAMA_URL is required/,
      );
    },
  );

  it.each([
    ['URL', { ASK_LLAMA_API_KEY_FILE: KEY_PATH }],
    ['key file', { ASK_LLAMA_URL: FAKE_URL }],
    [
      'readable key file',
      { ASK_LLAMA_URL: FAKE_URL, ASK_LLAMA_API_KEY_FILE: '/missing/key' },
    ],
    ['URL despite Ollama settings', { ASK_OLLAMA_URL: FAKE_URL }],
  ])('refuses to start without the %s', (_, partial) => {
    expect(() => connectModel(partial)).toThrow(/ASK_LLAMA_/);
  });

  it('answers in one call and reports its numbers', async () => {
    const calls = stubLlama({ chat: flask });
    const onReply = vi.fn();
    const model = connectModel(llamaEnv, onReply);
    expect(
      await model.answer(
        'Which project used Flask?',
        'en',
        [],
        AbortSignal.timeout(DEADLINE_MS),
      ),
    ).toEqual({ status: 'answer', facts: ['spotify-overview'] });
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
      cache_prompt: true,
    });
    expect(body.response_format.json_schema.schema.required).toEqual([
      'asked',
      'facts',
      'answered',
    ]);
    expect(onReply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ promptMs: 400, generationMs: 100 }),
    );
  });

  it('logs numbers only, and only when asked to', async () => {
    stubLlama({ chat: flask });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await ask();
    expect(log).not.toHaveBeenCalled();
    await ask({ ASK_TIMINGS: 'on' });
    const line = String(log.mock.calls[0][0]);
    expect(JSON.parse(line)).toEqual({
      event: 'ask-model-timing',
      runtime: 'llama-server',
      promptMs: 400,
      generationMs: 100,
      promptTokens: 12,
      outputTokens: 11,
    });
  });

  it('fails on a truncated reply, an HTTP error and an unpinned alias', async () => {
    stubLlama({ chat: reply(['spotify-overview'], 'length') });
    await expect(ask()).rejects.toThrow('Invalid local model response');
    stubLlama({ chatStatus: 503 });
    await expect(ask()).rejects.toThrow('Local model unavailable');
    stubLlama({ ids: [OTHER_ALIAS] });
    await expect(ask()).rejects.toThrow('Pinned local model');
  });

  it('warms up both languages', async () => {
    const calls = stubLlama({ chat: flask });
    await connectModel(llamaEnv).warmUp(AbortSignal.timeout(DEADLINE_MS));
    const prompts = calls
      .filter(({ init }) => init?.body)
      .map(({ init }) => JSON.parse(String(init!.body)).messages[0].content);
    expect(prompts).toEqual([systemPrompt('en'), systemPrompt('de')]);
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

  it.each(['gemma4-e4b', 'qwen3-1.7b'])(
    'launches %s with one slot of the needed context per language',
    (name) => {
      const profile = JSON.parse(
        readFileSync(join(root, `deploy/llama/profiles/${name}.json`), 'utf8'),
      );
      expect(profile.parallelSlots).toBe(2);
      expect(profile.contextTokens).toBe(2 * CONTEXT_TOKENS);
    },
  );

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
