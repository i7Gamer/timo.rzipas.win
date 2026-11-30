// llama-server runtime for the evaluator: the settings the gateway reads
// (ASK_MODEL_RUNTIME, ASK_LLAMA_URL, ASK_LLAMA_API_KEY_FILE,
// ASK_LLAMA_MODEL_ALIAS), the identity request, and the cold-restart hook.
// llama-server never unloads its model, so "cold" is a process restart.
// The bearer key is read once from its file and only ever sent as an
// Authorization header: it is never logged, compared or put in a report.
// Settings are parsed by the gateway's own functions, so the evaluator can
// never accept or default differently from the gateway it measures.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  llamaBaseUrl,
  llamaModelAlias,
  modelRuntime as gatewayModelRuntime,
} from '../../services/ask/llama.ts';
import {
  callOllama,
  flagValue,
  gatewayOllamaFailures,
  ollamaSettings,
  type OllamaSettings,
} from './remote-ollama.ts';

export const RUNTIME_OLLAMA = 'ollama';
export const RUNTIME_LLAMA = 'llama-server';
const LLAMA_REQUEST_TIMEOUT_MS = 15_000;
/** How long the cold-restart command itself may run. */
export const COLD_RESTART_COMMAND_TIMEOUT_MS = 120_000;
/** How long llama-server may take to be ready again after the restart. */
export const COLD_RESTART_READY_TIMEOUT_MS = 120_000;
export const COLD_RESTART_POLL_MS = 500;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const ALIAS_DIGEST_PATTERN = /sha256-([0-9a-f]{64})$/;
const REDACTED = '<redacted>';
const SECRET_NAME_PATTERN = /KEY|TOKEN|SECRET|PASSWORD/;
const FILE_SETTING_SUFFIX = '_FILE';

export type ModelRuntime = typeof RUNTIME_OLLAMA | typeof RUNTIME_LLAMA;
type Env = Record<string, string | undefined>;

export interface LlamaSettings {
  runtime: typeof RUNTIME_LLAMA;
  /** Base URL without a trailing slash. */
  url: string;
  host: string;
  remote: boolean;
  /** The id llama-server must list in /v1/models. */
  alias: string;
  /** SHA-256 named by the alias (`...sha256-<64 hex>`), else null. */
  aliasDigest: string | null;
  /** Path of the file holding the bearer key. Never the key. */
  keyFile: string;
}

export type ModelSettings =
  | { runtime: typeof RUNTIME_OLLAMA; ollama: OllamaSettings }
  | { runtime: typeof RUNTIME_LLAMA; llama: LlamaSettings };

export function modelRuntime(env: Env): ModelRuntime {
  return gatewayModelRuntime(env);
}

const KEY_FILE_SETTING = 'ASK_LLAMA_API_KEY_FILE';

export function llamaSettings(env: Env): LlamaSettings {
  const url = new URL(llamaBaseUrl(env));
  const keyFile = env[KEY_FILE_SETTING];
  if (!keyFile)
    throw new Error(
      `${KEY_FILE_SETTING} is required when ASK_MODEL_RUNTIME=${RUNTIME_LLAMA}`,
    );
  const alias = llamaModelAlias(env);
  return {
    runtime: RUNTIME_LLAMA,
    url: url.origin,
    host: url.host,
    remote: !LOOPBACK_HOSTNAMES.has(url.hostname),
    alias,
    aliasDigest: ALIAS_DIGEST_PATTERN.exec(alias)?.[1] ?? null,
    keyFile,
  };
}

/** Evaluator modes; only `index` answers without calling the model. */
export type EvaluatorMode = 'http' | 'gateway' | 'lexical' | 'index';

/**
 * The environment the model settings come from. Every mode that calls the
 * model reads the same settings as the gateway: over HTTP they describe the
 * stack, in process (gateway, lexical) the gateway code reads them itself.
 */
export function modelSettingsEnv(mode: EvaluatorMode, env: Env): Env {
  return mode === 'index' ? {} : env;
}

/** The runtime the gateway is told to use, with its settings. */
export function modelSettings(env: Env): ModelSettings {
  return modelRuntime(env) === RUNTIME_LLAMA
    ? { runtime: RUNTIME_LLAMA, llama: llamaSettings(env) }
    : { runtime: RUNTIME_OLLAMA, ollama: ollamaSettings(env) };
}

/** Same settings with the URL the gateway uses during a proxied recovery. */
export function withGatewayUrl(settings: ModelSettings, url: string) {
  return settings.runtime === RUNTIME_LLAMA
    ? { ...settings, llama: { ...settings.llama, url } }
    : { ...settings, ollama: { ...settings.ollama, url } };
}

/** The bearer key from its file; errors never include the content. */
export function readApiKey(
  keyFile: string,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
) {
  let content: string;
  try {
    content = read(keyFile);
  } catch {
    throw new Error('ASK_LLAMA_API_KEY_FILE could not be read');
  }
  const key = content.trim();
  if (!key) throw new Error('ASK_LLAMA_API_KEY_FILE is empty');
  return key;
}

export function redactSecret(text: string, secret: string | undefined) {
  return secret ? text.split(secret).join(REDACTED) : text;
}

/**
 * ASK_* lines of the gateway's environment, safe to record: key file paths
 * are reduced to set/unset and secret-looking values are hidden.
 */
export function safeAskEnvironment(lines: readonly string[]) {
  return lines
    .filter((line) => line.startsWith('ASK_'))
    .map((line) => {
      const separator = line.indexOf('=');
      const name = line.slice(0, separator < 0 ? undefined : separator);
      const value = separator < 0 ? '' : line.slice(separator + 1);
      if (!SECRET_NAME_PATTERN.test(name)) return line;
      if (name.endsWith(FILE_SETTING_SUFFIX))
        return `${name}=${value ? '<set>' : '<unset>'}`;
      return `${name}=${REDACTED}`;
    });
}

function parsePrintenv(printenv: string) {
  const env: Record<string, string> = {};
  for (const line of printenv.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator > 0)
      env[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return env;
}

/**
 * Failures when the `ask` container's environment points the gateway at a
 * different runtime, URL or alias than the evaluator measures. The key is
 * never compared: only that the gateway has a key file at all.
 */
export function gatewayModelFailures(
  printenv: string,
  expected: ModelSettings,
) {
  if (expected.runtime === RUNTIME_OLLAMA) {
    const env = parsePrintenv(printenv);
    if (env.ASK_MODEL_RUNTIME?.trim() === RUNTIME_LLAMA)
      return [
        `the gateway uses runtime ${RUNTIME_LLAMA}, the evaluator ${RUNTIME_OLLAMA}`,
      ];
    return gatewayOllamaFailures(printenv, expected.ollama);
  }
  const env = parsePrintenv(printenv);
  let actual: LlamaSettings;
  try {
    if (modelRuntime(env) !== RUNTIME_LLAMA)
      return [
        `the gateway uses runtime ${modelRuntime(env)}, the evaluator ${RUNTIME_LLAMA}`,
      ];
    actual = llamaSettings(env);
  } catch (error) {
    return [
      `the gateway's llama-server settings are invalid: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
  const { llama } = expected;
  const failures: string[] = [];
  if (actual.url !== llama.url)
    failures.push(
      `the gateway uses llama-server at ${actual.url}, the evaluator at ${llama.url}`,
    );
  if (actual.alias !== llama.alias)
    failures.push(
      `the gateway uses model alias ${actual.alias}, the evaluator ${llama.alias}`,
    );
  return failures;
}

/** A llama-server call (GET); null when it failed. */
export type LlamaApi = (path: string) => Promise<unknown>;

/** Calls llama-server with the bearer key; redirects are refused. */
export function llamaApi({
  url,
  key,
  fetchImpl,
  timeoutMs = LLAMA_REQUEST_TIMEOUT_MS,
}: {
  url: string;
  key: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): LlamaApi {
  return (path) =>
    callOllama({
      url,
      path,
      headers: { Authorization: `Bearer ${key}` },
      fetchImpl,
      timeoutMs,
    });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object';

/** Ids listed by /v1/models; null when the body is not a model list. */
function listedModels(body: unknown) {
  if (!isRecord(body) || !Array.isArray(body.data)) return null;
  return (body.data as unknown[]).flatMap((entry) =>
    isRecord(entry) && typeof entry.id === 'string' ? [entry.id] : [],
  );
}

const healthOk = (body: unknown) => isRecord(body) && body.status === 'ok';

/** Runtime, host, alias and build of the llama-server the gateway uses. */
export async function llamaIdentity(settings: LlamaSettings, api: LlamaApi) {
  const models = listedModels(await api('/v1/models'));
  const props = await api('/props');
  return {
    runtime: settings.runtime,
    url: settings.url,
    host: settings.host,
    remote: settings.remote,
    alias: settings.alias,
    aliasDigest: settings.aliasDigest,
    aliasListed: models ? models.includes(settings.alias) : null,
    buildInfo:
      isRecord(props) && typeof props.build_info === 'string'
        ? props.build_info
        : null,
    apiKeyFileSet: Boolean(settings.keyFile),
  };
}

export type RestartResult =
  { ready: true; ms: number } | { ready: false; error: string };

/**
 * Runs the restart, then waits until /health is ok and /v1/models lists the
 * alias. The caller times the first request after this returns as cold.
 */
export async function restartAndWait({
  restart,
  api,
  alias,
  timeoutMs,
  pollMs,
  sleep,
  now,
  secret,
}: {
  restart: () => Promise<void>;
  api: LlamaApi;
  alias: string;
  timeoutMs: number;
  pollMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Removed from every error message. */
  secret?: string;
}): Promise<RestartResult> {
  const started = now();
  try {
    await restart();
  } catch (error) {
    return {
      ready: false,
      error: redactSecret(
        `cold-restart command failed: ${error instanceof Error ? error.message : String(error)}`,
        secret,
      ),
    };
  }
  const deadline = now() + timeoutMs;
  let healthy = false;
  for (;;) {
    healthy = healthOk(await api('/health'));
    if (healthy && listedModels(await api('/v1/models'))?.includes(alias))
      return { ready: true, ms: Math.round(now() - started) };
    if (now() >= deadline) break;
    await sleep(pollMs);
  }
  return {
    ready: false,
    error: healthy
      ? 'llama-server does not list the model alias after the restart'
      : `llama-server was not ready (/health) ${timeoutMs} ms after the restart`,
  };
}

/** Runs `file args` without a shell; errors carry the exit code only. */
export function runRestartCommand({
  file,
  args,
  timeoutMs = COLD_RESTART_COMMAND_TIMEOUT_MS,
  execFileImpl = execFile,
}: {
  file: string;
  args: readonly string[];
  timeoutMs?: number;
  execFileImpl?: typeof execFile;
}) {
  return new Promise<void>((resolve, reject) => {
    execFileImpl(
      file,
      [...args],
      { timeout: timeoutMs, windowsHide: true },
      (error) => {
        if (!error) return resolve();
        const { code, signal } = error as NodeJS.ErrnoException & {
          signal?: string;
        };
        reject(
          new Error(
            typeof code === 'number'
              ? `exit code ${code}`
              : String(code ?? signal ?? 'failed'),
          ),
        );
      },
    );
  });
}

/** All values of a repeated flag, in order. */
function flagValues(argv: readonly string[], name: string) {
  const values: string[] = [];
  argv.forEach((token, index) => {
    if (token !== name) return;
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${name} requires a value`);
    values.push(value);
  });
  return values;
}

/** `--cold-restart-command <file> [--cold-restart-arg <arg>]...` */
export function coldRestartCommand(argv: readonly string[]) {
  const file = flagValue(argv, '--cold-restart-command');
  const args = flagValues(argv, '--cold-restart-arg');
  if (!file) {
    if (args.length)
      throw new Error('--cold-restart-arg needs --cold-restart-command');
    return undefined;
  }
  return { file, args };
}

/** Why no cold measurement is possible, or null when one can be taken. */
export function coldUnavailableReason(
  settings: ModelSettings,
  hasRestartCommand: boolean,
) {
  return settings.runtime === RUNTIME_LLAMA && !hasRestartCommand
    ? 'llama-server never unloads its model; pass --cold-restart-command (and --cold-restart-arg) to restart it'
    : null;
}
