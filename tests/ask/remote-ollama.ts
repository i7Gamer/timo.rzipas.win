// Ollama settings, transport and recovery planning for the evaluator, so the
// model gate measures a remote Ollama exactly like the packaged local one.
// Everything here is pure or takes its I/O as an argument; evaluate.ts wires
// it to Docker Compose and the network.
import { ollamaModelDigest } from '../../services/ask/ollama.ts';
import { wholeBudgetMs } from './budget.ts';
import { modelResidency, type Residency } from './gate.ts';

/** The gateway's defaults (ASK_OLLAMA_URL, ASK_OLLAMA_MODEL). */
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11435';
export const DEFAULT_OLLAMA_MODEL = 'qwen3:1.7b';
/** The recovery proxy listens on loopback unless told otherwise. */
export const DEFAULT_PROXY_BIND = '127.0.0.1';
const OLLAMA_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_HTTP_PORT = 80;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const COMPOSE_BASE_SERVICES = ['website', 'ask'];
const COMPOSE_LOCAL_OLLAMA_SERVICE = 'ollama';

export interface OllamaSettings {
  /** Base URL without a trailing slash. */
  url: string;
  /** host[:port] of the URL, recorded in reports. */
  host: string;
  model: string;
  /** The pinned digest, by the gateway's own rule (ASK_OLLAMA_MODEL_DIGEST). */
  digest: string;
  /** True when Ollama runs on another machine (not a loopback host). */
  remote: boolean;
}

/** An Ollama call: GET without a body, POST with one; null when it failed. */
export type OllamaApi = (path: string, body?: object) => Promise<unknown>;

export function parseBaseUrl(raw: string, name: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error(`${name} must use http or https`);
  if (url.username || url.password)
    throw new Error(`${name} must not contain credentials`);
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash)
    throw new Error(
      `${name} must be a base URL without path, query or fragment`,
    );
  return url;
}

/** Reads the same two settings the gateway reads. */
export function ollamaSettings(
  env: Record<string, string | undefined>,
): OllamaSettings {
  const url = parseBaseUrl(
    env.ASK_OLLAMA_URL?.trim() || DEFAULT_OLLAMA_URL,
    'ASK_OLLAMA_URL',
  );
  const model = env.ASK_OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
  return {
    url: url.origin,
    host: url.host,
    model,
    digest: ollamaModelDigest(
      { ASK_OLLAMA_MODEL_DIGEST: env.ASK_OLLAMA_MODEL_DIGEST?.trim() },
      model,
    ),
    remote: !LOOPBACK_HOSTNAMES.has(url.hostname),
  };
}

/** The value after `name` in argv; undefined when the flag is absent. */
export function flagValue(argv: readonly string[], name: string) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith('--'))
    throw new Error(`${name} requires a value`);
  return value;
}

/** Calls Ollama directly from this machine; null on any failure. */
export async function callOllama({
  url,
  path,
  body,
  headers,
  fetchImpl = fetch,
  timeoutMs = OLLAMA_REQUEST_TIMEOUT_MS,
}: {
  url: string;
  path: string;
  body?: object;
  /** Extra request headers, e.g. an Authorization header. */
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<unknown> {
  const timeout = wholeBudgetMs(timeoutMs);
  if (timeout === null) return null;
  try {
    const response = await fetchImpl(url + path, {
      ...(body
        ? {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : headers
          ? { headers }
          : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/** Digest of the local (not hosted) model in an /api/tags body. */
export function modelDigestFromTags(tags: unknown, model: string) {
  if (!tags || typeof tags !== 'object' || !('models' in tags)) return null;
  const { models } = tags;
  if (!Array.isArray(models)) return null;
  for (const entry of models as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const { name, digest, remote_model, remote_host } = entry as Record<
      string,
      unknown
    >;
    if (
      name === model &&
      typeof digest === 'string' &&
      !remote_model &&
      !remote_host
    )
      return digest;
  }
  return null;
}

export function ollamaVersion(body: unknown) {
  if (!body || typeof body !== 'object' || !('version' in body)) return null;
  return typeof body.version === 'string' && body.version ? body.version : null;
}

/** Host, version and model digest of the Ollama the gateway uses. */
export async function ollamaIdentity(settings: OllamaSettings, api: OllamaApi) {
  return {
    url: settings.url,
    host: settings.host,
    remote: settings.remote,
    model: settings.model,
    version: ollamaVersion(await api('/api/version')),
    modelDigest: modelDigestFromTags(await api('/api/tags'), settings.model),
  };
}

/**
 * Unloads the model (`keep_alive: 0`) and waits until /api/ps no longer lists
 * it. Only a clean /api/ps reading that omits the model is 'unloaded'; an
 * unreadable one ends the wait at once as 'unknown'.
 */
export async function unloadModel({
  api,
  model,
  timeoutMs,
  pollMs,
  sleep,
  now,
}: {
  api: OllamaApi;
  model: string;
  timeoutMs: number;
  pollMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}): Promise<Residency> {
  await api('/api/generate', { model, keep_alive: 0 });
  const deadline = now() + timeoutMs;
  for (;;) {
    const residency = modelResidency(await api('/api/ps'), model);
    if (residency !== 'resident' || now() >= deadline) return residency;
    await sleep(pollMs);
  }
}

/** Compose services that must exist in the evaluated project. */
export function composeServices(settings: { remote: boolean }) {
  return settings.remote
    ? [...COMPOSE_BASE_SERVICES]
    : [...COMPOSE_BASE_SERVICES, COMPOSE_LOCAL_OLLAMA_SERVICE];
}

/**
 * Failures when the `ask` container's environment (`printenv` output) points
 * the gateway at a different Ollama or model than the evaluator measures;
 * unloading one Ollama while the gateway uses another proves nothing.
 */
export function gatewayOllamaFailures(
  printenv: string,
  expected: OllamaSettings,
) {
  const env: Record<string, string> = {};
  for (const line of printenv.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator > 0)
      env[line.slice(0, separator)] = line.slice(separator + 1);
  }
  let actual: OllamaSettings;
  try {
    actual = ollamaSettings(env);
  } catch (error) {
    return [
      `the gateway's Ollama settings are invalid: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
  const failures: string[] = [];
  if (actual.url !== expected.url)
    failures.push(
      `the gateway uses Ollama at ${actual.url}, the evaluator at ${expected.url}`,
    );
  if (actual.model !== expected.model)
    failures.push(
      `the gateway uses model ${actual.model}, the evaluator ${expected.model}`,
    );
  else if (actual.digest !== expected.digest)
    failures.push(
      `the gateway pins model digest ${actual.digest}, the evaluator ${expected.digest}`,
    );
  return failures;
}

export type RecoveryPlan =
  | { kind: 'compose-pause' }
  | {
      kind: 'proxy';
      listenHost: string;
      listenPort: number;
      target: { host: string; port: number };
      /** What the gateway's model URL setting must be for the run. */
      gatewayUrl: string;
    };

/**
 * How the outage is produced. A local Ollama is a container that Compose
 * pauses. A remote one has none, so the gateway talks to an evaluator-owned
 * TCP proxy (`proxyUrl`, as the gateway reaches it) that forwards to it and
 * can be cut.
 */
export function recoveryPlan({
  settings,
  proxyUrl,
  bind = DEFAULT_PROXY_BIND,
  urlSetting = 'ASK_OLLAMA_URL',
}: {
  /** `remote: true` means no Compose container can be paused. */
  settings: { url: string; remote: boolean };
  proxyUrl?: string;
  bind?: string;
  /** The setting that names the model server, for error messages. */
  urlSetting?: string;
}): RecoveryPlan {
  if (!proxyUrl) {
    if (settings.remote)
      throw new Error(
        `the model server (${urlSetting}) has no container to pause; pass --recovery-proxy with the URL the gateway uses to reach this machine`,
      );
    return { kind: 'compose-pause' };
  }
  if (!settings.remote)
    throw new Error(
      '--recovery-proxy is for a remote Ollama; a local one is paused through Compose',
    );
  const proxy = parseBaseUrl(proxyUrl, '--recovery-proxy');
  const target = new URL(settings.url);
  if (target.protocol !== 'http:')
    throw new Error(
      `the recovery proxy forwards plain http only; ${urlSetting} must use http`,
    );
  if (!proxy.port) throw new Error('--recovery-proxy needs an explicit port');
  if (proxy.origin === target.origin)
    throw new Error(`--recovery-proxy must differ from ${urlSetting}`);
  return {
    kind: 'proxy',
    listenHost: bind,
    listenPort: Number(proxy.port),
    target: {
      host: target.hostname,
      port: target.port ? Number(target.port) : DEFAULT_HTTP_PORT,
    },
    gatewayUrl: proxy.origin,
  };
}
