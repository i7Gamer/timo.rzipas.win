import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLlamaRequest,
  buildOllamaRequest,
  createAdapter,
  llamaToOllamaResponse,
  type Adapter,
} from '../../../tests/ask/runtime-bench/adapter.ts';
import type { BenchSettings } from '../../../tests/ask/runtime-bench/config.ts';
import {
  startFakeLlamaServer,
  startFakeOllama,
  type FakeServer,
} from '../../../tests/ask/runtime-bench/fakes.ts';
import { MODEL, MODEL_DIGEST } from '../../../services/ask/ollama.ts';

const settings: BenchSettings = {
  threads: 6,
  contextTokens: 2048,
  maxOutputTokens: 96,
  gpu: false,
};
const format = {
  type: 'object',
  required: ['slots', 'incomplete'],
  properties: { slots: { type: 'array' }, incomplete: { type: 'boolean' } },
};
const messages = [
  { role: 'system', content: 'Choose slots.' },
  {
    role: 'user',
    content: JSON.stringify({
      evidence: [{ slot: 1, facet: 'Flask', fact: 'Timo used Flask.' }],
      question: 'Which project used Flask?',
    }),
  },
];
const gatewayBody = {
  model: MODEL,
  stream: false,
  think: false,
  keep_alive: '2m',
  options: {
    temperature: 0,
    seed: 23,
    num_ctx: 2048,
    num_predict: 96,
    num_thread: 4,
  },
  format,
  messages,
};
const llamaReply = {
  choices: [
    {
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: '{"slots":[1],"incomplete":false}',
      },
    },
  ],
  usage: { prompt_tokens: 120, completion_tokens: 11 },
  timings: { prompt_ms: 400, predicted_ms: 1000 },
};

describe('buildOllamaRequest', () => {
  it('keeps prompt, schema and sampling and applies the bench settings', () => {
    expect(
      buildOllamaRequest(gatewayBody, { model: 'bench-4b', settings }),
    ).toEqual({
      model: 'bench-4b',
      stream: false,
      think: false,
      keep_alive: '10m',
      options: {
        temperature: 0,
        seed: 23,
        num_ctx: 2048,
        num_predict: 96,
        num_thread: 6,
        num_gpu: 0,
      },
      format,
      messages,
    });
  });

  it('leaves GPU offload to Ollama when the GPU run is on', () => {
    const request = buildOllamaRequest(gatewayBody, {
      model: 'm',
      settings: { ...settings, gpu: true },
    });
    expect(request.options).not.toHaveProperty('num_gpu');
  });

  it('overrides context and output cap even if the gateway differs', () => {
    const request = buildOllamaRequest(
      {
        ...gatewayBody,
        options: { ...gatewayBody.options, num_ctx: 4096, num_predict: 500 },
      },
      { model: 'm', settings },
    );
    expect(request.options).toMatchObject({ num_ctx: 2048, num_predict: 96 });
  });
});

describe('buildLlamaRequest', () => {
  it('maps the schema to a json_schema response format', () => {
    expect(buildLlamaRequest(gatewayBody, { model: 'm', settings })).toEqual({
      model: 'm',
      stream: false,
      temperature: 0,
      seed: 23,
      max_tokens: 96,
      cache_prompt: true,
      chat_template_kwargs: { enable_thinking: false },
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'selection', strict: true, schema: format },
      },
      messages,
    });
  });
});

describe('llamaToOllamaResponse', () => {
  it('translates content, stop reason, counts and timings', () => {
    expect(llamaToOllamaResponse(llamaReply)).toEqual({
      done: true,
      done_reason: 'stop',
      message: {
        role: 'assistant',
        content: '{"slots":[1],"incomplete":false}',
      },
      total_duration: 1_400_000_000,
      load_duration: 0,
      prompt_eval_duration: 400_000_000,
      eval_duration: 1_000_000_000,
      prompt_eval_count: 120,
      eval_count: 11,
    });
  });

  it('reports a cut-off reply as length, not stop', () => {
    const cut = {
      ...llamaReply,
      choices: [{ ...llamaReply.choices[0], finish_reason: 'length' }],
    };
    expect(llamaToOllamaResponse(cut)).toMatchObject({ done_reason: 'length' });
  });

  it('tolerates missing usage and timings', () => {
    const bare = { choices: [llamaReply.choices[0]] };
    expect(llamaToOllamaResponse(bare)).toMatchObject({
      total_duration: 0,
      prompt_eval_count: 0,
      eval_count: 0,
    });
  });

  it.each([
    ['not an object', 'text'],
    ['no choices', {}],
    ['empty choices', { choices: [] }],
    ['no message', { choices: [{ finish_reason: 'stop' }] }],
    [
      'non-string content',
      { choices: [{ finish_reason: 'stop', message: { content: 3 } }] },
    ],
    ['no finish reason', { choices: [{ message: { content: '{}' } }] }],
  ])('rejects a reply with %s', (_name, reply) => {
    expect(() => llamaToOllamaResponse(reply)).toThrow(/llama-server/);
  });
});

describe('adapter over fake runtimes', () => {
  const open: { close(): Promise<void> }[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((server) => server.close()));
  });
  async function start(
    runtime: 'ollama' | 'llama-server',
    fake: FakeServer,
    onRequest?: (hash: string) => void,
  ): Promise<Adapter> {
    open.push(fake);
    const adapter = await createAdapter({
      runtime,
      upstream: fake.origin,
      model: 'bench-model',
      settings,
      advertise: { name: MODEL, digest: MODEL_DIGEST },
      onRequest,
    });
    open.push(adapter);
    return adapter;
  }
  const post = (adapter: Adapter, body: unknown, path = '/api/chat') =>
    fetch(adapter.origin + path, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(2_000),
    });

  it('forwards the translated request to Ollama and returns its reply', async () => {
    const fake = await startFakeOllama();
    const adapter = await start('ollama', fake);
    const response = await post(adapter, gatewayBody);
    const reply = await response.json();
    expect(response.status).toBe(200);
    expect(reply).toMatchObject({
      done: true,
      done_reason: 'stop',
      message: { content: '{"slots":[1],"incomplete":false}' },
    });
    expect(fake.requests).toEqual([
      buildOllamaRequest(gatewayBody, { model: 'bench-model', settings }),
    ]);
  });

  it('forwards to llama-server and translates the reply to Ollama shape', async () => {
    const fake = await startFakeLlamaServer();
    const adapter = await start('llama-server', fake);
    const reply = await (await post(adapter, gatewayBody)).json();
    expect(reply).toMatchObject({
      done: true,
      done_reason: 'stop',
      message: {
        role: 'assistant',
        content: '{"slots":[1],"incomplete":false}',
      },
    });
    expect(fake.requests).toEqual([
      buildLlamaRequest(gatewayBody, { model: 'bench-model', settings }),
    ]);
  });

  it('reports a hash of every gateway request body', async () => {
    const hashes: string[] = [];
    const adapter = await start('ollama', await startFakeOllama(), (hash) =>
      hashes.push(hash),
    );
    await post(adapter, gatewayBody);
    expect(hashes).toEqual([
      createHash('sha256').update(JSON.stringify(gatewayBody)).digest('hex'),
    ]);
  });

  it('advertises the pinned gateway model on /api/tags', async () => {
    const adapter = await start('ollama', await startFakeOllama());
    const tags = await (await fetch(adapter.origin + '/api/tags')).json();
    expect(tags).toEqual({ models: [{ name: MODEL, digest: MODEL_DIGEST }] });
  });

  it('answers 404 for other paths and 405 for other methods', async () => {
    const adapter = await start('ollama', await startFakeOllama());
    expect((await post(adapter, {}, '/api/other')).status).toBe(404);
    expect((await fetch(adapter.origin + '/api/chat')).status).toBe(405);
  });

  it('answers 400 for a body that is not JSON', async () => {
    const adapter = await start('ollama', await startFakeOllama());
    expect((await post(adapter, 'not json')).status).toBe(400);
  });

  it('answers 502 when the runtime fails', async () => {
    const adapter = await start(
      'llama-server',
      await startFakeLlamaServer({ mode: 'http-error' }),
    );
    expect((await post(adapter, gatewayBody)).status).toBe(502);
  });

  it('answers 502 when the runtime is unreachable', async () => {
    const fake = await startFakeOllama();
    const adapter = await start('ollama', fake);
    await fake.close();
    expect((await post(adapter, gatewayBody)).status).toBe(502);
  });

  it('answers 502 when llama-server returns an unusable reply', async () => {
    const adapter = await start(
      'llama-server',
      await startFakeLlamaServer({ mode: 'malformed' }),
    );
    expect((await post(adapter, gatewayBody)).status).toBe(502);
  });

  it('passes an invalid-JSON model reply through untouched', async () => {
    const adapter = await start(
      'ollama',
      await startFakeOllama({ mode: 'invalid-json' }),
    );
    const reply = await (await post(adapter, gatewayBody)).json();
    expect(reply.message.content).toBe('not json{');
  });

  it('survives a client that gives up on a hanging runtime', async () => {
    const fake = await startFakeOllama({ mode: 'hang' });
    const adapter = await start('ollama', fake);
    await expect(
      fetch(adapter.origin + '/api/chat', {
        method: 'POST',
        body: JSON.stringify(gatewayBody),
        signal: AbortSignal.timeout(100),
      }),
    ).rejects.toThrow();
    fake.options.mode = 'ok';
    expect((await post(adapter, gatewayBody)).status).toBe(200);
  });
});
