import { readFileSync } from 'node:fs';
import { parseBaseUrl } from './base-url.ts';

/** Runtimes that can serve the selector. */
export const MODEL_RUNTIMES = ['ollama', 'llama-server'] as const;
export type ModelRuntime = (typeof MODEL_RUNTIMES)[number];
export const DEFAULT_RUNTIME: ModelRuntime = 'llama-server';

/**
 * The runtime: ASK_MODEL_RUNTIME, else llama-server. Empty counts as unset.
 * There is no fallback between runtimes: a missing llama-server setting stops
 * the gateway, and Ollama is used only when it is named.
 */
export function modelRuntime(
  env: Record<string, string | undefined>,
): ModelRuntime {
  const value = env.ASK_MODEL_RUNTIME || DEFAULT_RUNTIME;
  if (!(MODEL_RUNTIMES as readonly string[]).includes(value))
    throw new Error('ASK_MODEL_RUNTIME must be ollama or llama-server');
  return value as ModelRuntime;
}

/** SHA-256 of the reviewed Gemma 4 E4B GGUF the dev PC start script verifies. */
export const DEFAULT_LLAMA_MODEL_SHA256 =
  '370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c';
/** Model name in front of the digest of the default alias. */
const DEFAULT_LLAMA_MODEL_NAME = 'gemma4-e4b';
/**
 * The model id llama-server must report (its --alias). The start script sets
 * it only after the GGUF's SHA-256 matched, so the alias is the pin. It is
 * plain ASCII: a look-alike character in a pin would never match.
 */
export const DEFAULT_LLAMA_ALIAS = `${DEFAULT_LLAMA_MODEL_NAME}@sha256-${DEFAULT_LLAMA_MODEL_SHA256}`;
export const MAX_ALIAS_LENGTH = 160;
// Printable ASCII without spaces.
const ALIAS = /^[!-~]+$/;

/** The pinned alias: ASK_LLAMA_MODEL_ALIAS, else the reviewed default. */
export function llamaModelAlias(env: Record<string, string | undefined>) {
  const value = env.ASK_LLAMA_MODEL_ALIAS || undefined;
  if (value === undefined) return DEFAULT_LLAMA_ALIAS;
  if (value.length > MAX_ALIAS_LENGTH || !ALIAS.test(value))
    throw new Error('ASK_LLAMA_MODEL_ALIAS is not a valid model id');
  return value;
}

/** Base URL of llama-server: ASK_LLAMA_URL, required. */
export function llamaBaseUrl(env: Record<string, string | undefined>) {
  const value = env.ASK_LLAMA_URL;
  if (value === undefined)
    throw new Error(
      'ASK_LLAMA_URL is required for ASK_MODEL_RUNTIME=llama-server',
    );
  return parseBaseUrl(value, 'ASK_LLAMA_URL');
}

/**
 * Reads the bearer key from ASK_LLAMA_API_KEY_FILE. Errors never carry the
 * key or the reader's own message.
 */
export function readLlamaApiKey(
  env: Record<string, string | undefined>,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
) {
  const path = env.ASK_LLAMA_API_KEY_FILE;
  if (!path)
    throw new Error(
      'ASK_LLAMA_API_KEY_FILE is required for ASK_MODEL_RUNTIME=llama-server',
    );
  let text: string;
  try {
    text = read(path);
  } catch {
    throw new Error('ASK_LLAMA_API_KEY_FILE cannot be read');
  }
  const key = text.trim();
  if (!key) throw new Error('ASK_LLAMA_API_KEY_FILE is empty');
  return key;
}

/**
 * Where and as whom to call llama-server. The key stays inside `headers`, so
 * logging or serialising the configuration cannot show it.
 */
export interface LlamaConfig {
  url: string;
  alias: string;
  headers(): Record<string, string>;
}

export function loadLlamaConfig(
  env: Record<string, string | undefined>,
  read?: (path: string) => string,
): LlamaConfig {
  const url = llamaBaseUrl(env);
  const alias = llamaModelAlias(env);
  const authorization = `Bearer ${readLlamaApiKey(env, read)}`;
  return { url, alias, headers: () => ({ Authorization: authorization }) };
}

/** Per-request sampling, shared with the Ollama path. */
export interface LlamaSampling {
  temperature: number;
  seed: number;
  maxTokens: number;
}

const SCHEMA_NAME = 'selection';
const NS_PER_MS = 1_000_000;

/**
 * The gateway's chat request as llama-server's /v1/chat/completions body.
 * Context size and threads are launch flags of llama-server, not request
 * fields.
 */
export function buildLlamaRequest(
  alias: string,
  messages: readonly { role: string; content: string }[],
  format: object,
  { temperature, seed, maxTokens }: LlamaSampling,
) {
  return {
    model: alias,
    stream: false,
    temperature,
    seed,
    max_tokens: maxTokens,
    cache_prompt: true,
    chat_template_kwargs: { enable_thinking: false },
    response_format: {
      type: 'json_schema',
      json_schema: { name: SCHEMA_NAME, strict: true, schema: format },
    },
    messages,
  };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const toNs = (ms: number) => Math.round(ms * NS_PER_MS);

/** Message fields llama-server fills with a model's reasoning text. */
const REASONING_FIELDS = ['reasoning_content', 'reasoning'] as const;
const hasReasoning = (message: Record<string, unknown>) =>
  REASONING_FIELDS.some((field) => {
    const text = message[field];
    return typeof text === 'string' && text.trim() !== '';
  });

/** Rewrites a llama-server completion in the shape of an Ollama chat reply. */
export function llamaToOllamaResponse(reply: unknown) {
  const top = record(reply);
  const choice = record(
    Array.isArray(top?.choices) ? (top.choices as unknown[])[0] : undefined,
  );
  const message = record(choice?.message);
  if (
    !top ||
    !choice ||
    typeof message?.content !== 'string' ||
    typeof choice.finish_reason !== 'string'
  )
    throw new Error('Invalid local model response');
  // The shipped template disables thinking; reasoning text means a different
  // template or settings are active. Its content is never put in the error.
  if (hasReasoning(message)) throw new Error('Local model returned reasoning');
  const usage = record(top.usage);
  const timings = record(top.timings);
  const promptMs = count(timings?.prompt_ms);
  const generationMs = count(timings?.predicted_ms);
  return {
    done: true,
    done_reason: choice.finish_reason,
    message: { role: 'assistant', content: message.content },
    total_duration: toNs(promptMs + generationMs),
    // llama-server keeps the model loaded.
    load_duration: 0,
    prompt_eval_duration: toNs(promptMs),
    eval_duration: toNs(generationMs),
    prompt_eval_count: count(usage?.prompt_tokens),
    eval_count: count(usage?.completion_tokens),
  };
}

/** Throws unless /v1/models lists the pinned alias. */
export async function checkLlamaModel(
  config: LlamaConfig,
  signal: AbortSignal,
) {
  const response = await fetch(config.url + '/v1/models', {
    signal,
    redirect: 'error',
    headers: config.headers(),
  });
  if (!response.ok) throw new Error('Local model catalogue unavailable');
  const { data } = (await response.json()) as { data?: unknown };
  if (
    !Array.isArray(data) ||
    !data.some((model) => record(model)?.id === config.alias)
  )
    throw new Error('Pinned local model unavailable');
}

/** One checked chat call; resolves to an Ollama-shaped reply. */
export async function chatWithLlama(
  config: LlamaConfig,
  messages: readonly { role: string; content: string }[],
  format: object,
  signal: AbortSignal,
  sampling: LlamaSampling,
) {
  await checkLlamaModel(config, signal);
  const response = await fetch(config.url + '/v1/chat/completions', {
    signal,
    redirect: 'error',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...config.headers() },
    body: JSON.stringify(
      buildLlamaRequest(config.alias, messages, format, sampling),
    ),
  });
  if (!response.ok) throw new Error('Local model unavailable');
  return llamaToOllamaResponse(await response.json());
}
