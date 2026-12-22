import { parseBaseUrl } from './base-url.ts';
import type { ModelReply, Sampling } from './model-reply.ts';

type Env = Record<string, string | undefined>;

/** The loopback Ollama of the packaged stack (deploy/docker-compose.ask.yml). */
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11435';

/**
 * Base URL of Ollama: ASK_OLLAMA_URL, else the packaged stack's loopback. Only
 * an http(s) origin is accepted, so the value can hold no credentials, path,
 * query or fragment. The error never quotes the value.
 */
export function ollamaBaseUrl(env: Env) {
  const value = env.ASK_OLLAMA_URL;
  return value === undefined
    ? DEFAULT_OLLAMA_URL
    : parseBaseUrl(value, 'ASK_OLLAMA_URL');
}

export const DEFAULT_OLLAMA_MODEL = 'qwen3:1.7b';
export const MAX_MODEL_NAME_LENGTH = 128;
// Ollama names: letters, digits and . _ - / : (registry paths and tags).
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/;

/** The model: ASK_OLLAMA_MODEL, else the pinned default. */
export function ollamaModel(env: Env) {
  const value = env.ASK_OLLAMA_MODEL;
  if (value === undefined) return DEFAULT_OLLAMA_MODEL;
  if (value.length > MAX_MODEL_NAME_LENGTH || !MODEL_NAME.test(value))
    throw new Error('ASK_OLLAMA_MODEL is not a valid Ollama model name');
  return value;
}

/** The reviewed digest of the default model. */
export const MODEL_DIGEST =
  '8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7';
/** An Ollama model digest as /api/tags reports it. */
const DIGEST = /^[0-9a-f]{64}$/;

/**
 * The digest the model must have: the pin of the default model, else
 * ASK_OLLAMA_MODEL_DIGEST, which an override must set. An empty value counts
 * as unset (Compose passes unset variables through as ""). The error never
 * quotes the value.
 */
export function ollamaModelDigest(env: Env, model: string) {
  const value = env.ASK_OLLAMA_MODEL_DIGEST || undefined;
  if (value !== undefined && !DIGEST.test(value))
    throw new Error(
      'ASK_OLLAMA_MODEL_DIGEST must be the 64 lowercase hex digits /api/tags reports',
    );
  if (model === DEFAULT_OLLAMA_MODEL) {
    if (value !== undefined && value !== MODEL_DIGEST)
      throw new Error(
        'ASK_OLLAMA_MODEL_DIGEST differs from the reviewed pin of the default model',
      );
    return MODEL_DIGEST;
  }
  if (value === undefined)
    throw new Error(
      'ASK_OLLAMA_MODEL_DIGEST is required when ASK_OLLAMA_MODEL is not the default',
    );
  return value;
}

/**
 * CPU threads per Ollama request. On a busy shared host, few threads finish
 * sooner than one per core, which stall each other; override with
 * ASK_OLLAMA_THREADS.
 */
export const DEFAULT_OLLAMA_THREADS = 4;
const MAX_OLLAMA_THREADS = 64;

export function ollamaThreads(env: Env) {
  const value = env.ASK_OLLAMA_THREADS;
  const threads = value && /^\d+$/.test(value) ? Number(value) : 0;
  return threads >= 1 && threads <= MAX_OLLAMA_THREADS
    ? threads
    : DEFAULT_OLLAMA_THREADS;
}

export interface OllamaConfig {
  url: string;
  model: string;
  digest: string;
  threads: number;
  /** How long Ollama keeps the model loaded after a request. */
  keepAlive: string;
}

export function loadOllamaConfig(env: Env): OllamaConfig {
  const model = ollamaModel(env);
  return {
    url: ollamaBaseUrl(env),
    model,
    digest: ollamaModelDigest(env, model),
    threads: ollamaThreads(env),
    keepAlive: env.ASK_KEEP_MODEL_WARM === 'on' ? '10m' : '2m',
  };
}

async function checkOllamaModel(config: OllamaConfig, signal: AbortSignal) {
  const tags = await fetch(config.url + '/api/tags', {
    signal,
    redirect: 'error',
  });
  if (!tags.ok) throw new Error('Local model catalogue unavailable');
  const { models } = (await tags.json()) as {
    models: {
      name: string;
      digest: string;
      remote_model?: string;
      remote_host?: string;
    }[];
  };
  if (
    !models.some(
      (model) =>
        model.name === config.model &&
        model.digest === config.digest &&
        !model.remote_model &&
        !model.remote_host,
    )
  )
    throw new Error('Pinned local model unavailable');
}

const NS_PER_MS = 1_000_000;
const toMs = (ns: unknown) =>
  typeof ns === 'number' ? Math.round(ns / NS_PER_MS) : 0;

/** One checked chat call. */
export async function chatWithOllama(
  config: OllamaConfig,
  messages: readonly { role: string; content: string }[],
  format: object,
  signal: AbortSignal,
  { temperature, seed, maxTokens, contextTokens }: Sampling,
): Promise<ModelReply> {
  await checkOllamaModel(config, signal);
  const response = await fetch(config.url + '/api/chat', {
    signal,
    redirect: 'error',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      stream: false,
      think: false,
      keep_alive: config.keepAlive,
      options: {
        temperature,
        seed,
        num_ctx: contextTokens,
        num_predict: maxTokens,
        num_thread: config.threads,
      },
      format,
      messages,
    }),
  });
  if (!response.ok) throw new Error('Local model unavailable');
  const output = await response.json();
  if (
    !output?.done ||
    typeof output.done_reason !== 'string' ||
    typeof output.message?.content !== 'string' ||
    output.message.tool_calls?.length
  )
    throw new Error('Invalid local model response');
  return {
    content: output.message.content,
    finishReason: output.done_reason,
    promptMs: toMs(output.prompt_eval_duration),
    generationMs: toMs(output.eval_duration),
    promptTokens: output.prompt_eval_count ?? 0,
    outputTokens: output.eval_count ?? 0,
  };
}
