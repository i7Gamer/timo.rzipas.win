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

/** One run of the model server process, as its operating system reports it. */
export interface Instance {
  pid: number;
  startTime: string;
}

/** Reads the probe command's `{"pid": N, "startTime": "..."}` output. */
export function parseInstance(text: string): Instance | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(body)) return null;
  const { pid, startTime } = body;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)
    return null;
  if (typeof startTime !== 'string' || !startTime.trim()) return null;
  return { pid, startTime: startTime.trim() };
}

/**
 * Whether the listener now belongs to a new process instance: both the pid and
 * the start time differ, so a reused pid or a warm server never passes.
 * Missing evidence is never a change.
 */
export function instanceChange(
  before: Instance | null,
  after: Instance | null,
): { changed: true } | { changed: false; reason: string } {
  if (!before)
    return {
      changed: false,
      reason: 'no instance evidence before the restart',
    };
  if (!after)
    return { changed: false, reason: 'no instance evidence after the restart' };
  if (before.pid === after.pid)
    return {
      changed: false,
      reason: `same pid ${after.pid} before and after the restart`,
    };
  if (before.startTime === after.startTime)
    return {
      changed: false,
      reason: `same start time ${after.startTime} before and after the restart`,
    };
  return { changed: true };
}

export type RestartResult =
  | {
      ready: true;
      /** Restart command start until /health is ok and the alias is listed. */
      ms: number;
      instance: { before: Instance; after: Instance };
    }
  | { ready: false; error: string };

/**
 * Probes the listener's process instance, runs the restart, then waits until
 * /health is ok, /v1/models lists the alias and the probe shows a new
 * instance. Without instance evidence, or with an unchanged instance, the
 * restart is not proven and the result is not ready. The caller times the
 * first request after this returns as cold, separately from `ms`.
 */
export async function restartAndWait({
  restart,
  probe,
  api,
  alias,
  timeoutMs,
  pollMs,
  sleep,
  now,
  secret,
}: {
  restart: () => Promise<void>;
  /** The process instance that owns the exact model listener; null if unknown. */
  probe: () => Promise<Instance | null>;
  api: LlamaApi;
  alias: string;
  timeoutMs: number;
  pollMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Removed from every error message. */
  secret?: string;
}): Promise<RestartResult> {
  const before = await probe();
  if (!before)
    return {
      ready: false,
      error: 'cold restart not proven: no instance evidence before the restart',
    };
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
  let listed = false;
  let notNew: string | null = null;
  for (;;) {
    healthy = healthOk(await api('/health'));
    listed =
      healthy &&
      Boolean(listedModels(await api('/v1/models'))?.includes(alias));
    if (listed) {
      const after = await probe();
      const change = instanceChange(before, after);
      if (change.changed && after)
        return {
          ready: true,
          ms: Math.round(now() - started),
          instance: { before, after },
        };
      notNew = change.changed ? null : change.reason;
    }
    if (now() >= deadline) break;
    await sleep(pollMs);
  }
  return {
    ready: false,
    error: listed
      ? `llama-server is not a new process instance after the restart: ${notNew}`
      : healthy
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

/** Runs the instance probe command; null (no evidence) on any failure. */
export function runInstanceProbe({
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
  return new Promise<Instance | null>((resolve) => {
    execFileImpl(
      file,
      [...args],
      { timeout: timeoutMs, windowsHide: true },
      (error, stdout) => resolve(error ? null : parseInstance(String(stdout))),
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

/** `--<name>-command <file> [--<name>-arg <arg>]...` */
function commandFromFlags(argv: readonly string[], name: string) {
  const file = flagValue(argv, `--${name}-command`);
  const args = flagValues(argv, `--${name}-arg`);
  if (!file) {
    if (args.length) throw new Error(`--${name}-arg needs --${name}-command`);
    return undefined;
  }
  return { file, args };
}

/** `--cold-restart-command <file> [--cold-restart-arg <arg>]...` */
export const coldRestartCommand = (argv: readonly string[]) =>
  commandFromFlags(argv, 'cold-restart');

/** `--instance-probe-command <file> [--instance-probe-arg <arg>]...` */
export const instanceProbeCommand = (argv: readonly string[]) =>
  commandFromFlags(argv, 'instance-probe');

/** Why no cold measurement is possible, or null when one can be taken. */
export function coldUnavailableReason(
  settings: ModelSettings,
  commands: { restart: boolean; probe: boolean },
) {
  if (settings.runtime !== RUNTIME_LLAMA) return null;
  if (!commands.restart)
    return 'llama-server never unloads its model; pass --cold-restart-command (and --cold-restart-arg) to restart it';
  if (!commands.probe)
    return 'a restart is only proven by a new process instance; pass --instance-probe-command (and --instance-probe-arg) printing {"pid": N, "startTime": "..."} of the process that owns the model listener';
  return null;
}
