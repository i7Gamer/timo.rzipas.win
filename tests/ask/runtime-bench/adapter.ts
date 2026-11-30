// Temporary adapter on its own loopback port. It accepts the exact request the
// gateway sends Ollama (/api/chat) and replays it against either runtime,
// then answers in Ollama's shape so the gateway code reads it unchanged.
import { createHash } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { LOOPBACK } from '../../../services/ask/local-profile.ts';
import {
  NS_PER_MS,
  SHA256_ALGORITHM,
  type BenchSettings,
  type Runtime,
} from './config.ts';

/** What the gateway posts to Ollama's /api/chat. */
export interface GatewayChatBody {
  model: string;
  stream: boolean;
  think?: boolean;
  keep_alive?: string;
  options: { temperature: number; seed: number } & Record<string, unknown>;
  format: object;
  messages: readonly { role: string; content: string }[];
}

interface Target {
  model: string;
  settings: BenchSettings;
}

/** Keeps the loaded model resident for the whole combination. */
const BENCH_KEEP_ALIVE = '10m';
const SCHEMA_NAME = 'selection';
const CPU_ONLY_GPU_LAYERS = 0;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const METHOD_NOT_ALLOWED = 405;
const BAD_GATEWAY = 502;

export function buildOllamaRequest(body: GatewayChatBody, target: Target) {
  const { temperature, seed } = body.options;
  const { settings } = target;
  return {
    model: target.model,
    stream: false,
    think: false,
    keep_alive: BENCH_KEEP_ALIVE,
    options: {
      temperature,
      seed,
      num_ctx: settings.contextTokens,
      num_predict: settings.maxOutputTokens,
      num_thread: settings.threads,
      ...(settings.gpu ? {} : { num_gpu: CPU_ONLY_GPU_LAYERS }),
    },
    format: body.format,
    messages: body.messages,
  };
}

/**
 * Context size, threads and GPU layers are llama-server launch flags, not
 * request fields; the controller sets them from the same BenchSettings.
 */
export function buildLlamaRequest(body: GatewayChatBody, target: Target) {
  const { temperature, seed } = body.options;
  return {
    model: target.model,
    stream: false,
    temperature,
    seed,
    max_tokens: target.settings.maxOutputTokens,
    cache_prompt: true,
    chat_template_kwargs: { enable_thinking: false },
    response_format: {
      type: 'json_schema',
      json_schema: { name: SCHEMA_NAME, strict: true, schema: body.format },
    },
    messages: body.messages,
  };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const toNs = (ms: number) => Math.round(ms * NS_PER_MS);

/** Rewrites a llama-server completion as an Ollama /api/chat reply. */
export function llamaToOllamaResponse(reply: unknown) {
  const choice = record(
    Array.isArray(record(reply)?.choices)
      ? (record(reply)!.choices as unknown[])[0]
      : undefined,
  );
  const message = record(choice?.message);
  if (
    !choice ||
    typeof message?.content !== 'string' ||
    typeof choice.finish_reason !== 'string'
  )
    throw new Error('Unusable llama-server reply');
  const usage = record(record(reply)!.usage);
  const timings = record(record(reply)!.timings);
  const promptMs = count(timings?.prompt_ms);
  const generationMs = count(timings?.predicted_ms);
  return {
    done: true,
    done_reason: choice.finish_reason,
    message: { role: 'assistant', content: message.content },
    total_duration: toNs(promptMs + generationMs),
    load_duration: 0,
    prompt_eval_duration: toNs(promptMs),
    eval_duration: toNs(generationMs),
    prompt_eval_count: count(usage?.prompt_tokens),
    eval_count: count(usage?.completion_tokens),
  };
}

export interface AdapterOptions {
  runtime: Runtime;
  /** Origin of the runtime, e.g. http://127.0.0.1:11434. */
  upstream: string;
  /** Model name the runtime knows (Ollama tag, or llama-server alias). */
  model: string;
  settings: BenchSettings;
  /** Model the gateway pins; served on /api/tags so its check passes. */
  advertise: { name: string; digest: string };
  /** Called with the SHA-256 of every gateway request body. */
  onRequest?: (hash: string) => void;
}

export interface Adapter {
  origin: string;
  close(): Promise<void>;
}

function readBody(request: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    let text = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => resolve(text));
    request.on('error', reject);
  });
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

export async function createAdapter(options: AdapterOptions): Promise<Adapter> {
  const { runtime, upstream, model, settings, advertise, onRequest } = options;
  const target = { model, settings };
  // Taken before the harness redirects fetch, so an upstream on the same origin
  // the gateway calls (a real Ollama) is not looped back into this adapter.
  const upstreamFetch = globalThis.fetch;
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/api/tags')
      return send(response, 200, { models: [advertise] });
    if (request.url !== '/api/chat')
      return send(response, NOT_FOUND, { error: 'not found' });
    if (request.method !== 'POST')
      return send(response, METHOD_NOT_ALLOWED, { error: 'POST only' });
    const text = await readBody(request);
    let body: GatewayChatBody;
    try {
      body = JSON.parse(text);
    } catch {
      return send(response, BAD_REQUEST, { error: 'invalid JSON' });
    }
    onRequest?.(createHash(SHA256_ALGORITHM).update(text).digest('hex'));
    // The gateway gave up (its deadline): stop waiting for the runtime too.
    const abort = new AbortController();
    response.on('close', () => abort.abort());
    try {
      const llama = runtime === 'llama-server';
      const upstreamResponse = await upstreamFetch(
        upstream + (llama ? '/v1/chat/completions' : '/api/chat'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            llama
              ? buildLlamaRequest(body, target)
              : buildOllamaRequest(body, target),
          ),
          signal: abort.signal,
        },
      );
      if (!upstreamResponse.ok)
        throw new Error('Runtime answered ' + upstreamResponse.status);
      const reply = await upstreamResponse.json();
      send(response, 200, llama ? llamaToOllamaResponse(reply) : reply);
    } catch (error) {
      if (!response.writableEnded)
        send(response, BAD_GATEWAY, { error: String(error) });
    }
  });
  server.listen(0, LOOPBACK);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return {
    origin: `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
