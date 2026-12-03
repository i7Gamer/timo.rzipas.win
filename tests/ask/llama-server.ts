// llama-server runtime for the evaluator: the settings the gateway reads
// (ASK_MODEL_RUNTIME, ASK_LLAMA_URL, ASK_LLAMA_API_KEY_FILE,
// ASK_LLAMA_MODEL_ALIAS), the identity request, and the cold-restart hook.
// llama-server never unloads its model, so "cold" is a process restart.
// The bearer key is read once from its file and only ever sent as an
// Authorization header: it is never logged, compared or put in a report.
// Settings are parsed by the gateway's own functions, so the evaluator can
// never accept or default differently from the gateway it measures.
import { execFile } from 'node:child_process';
import { budgetSpent, wholeBudgetMs } from './budget.ts';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { ReviewedDigests } from './receipt.ts';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const COLD_READY_TIMEOUT_SETTING = 'ASK_EVAL_COLD_READY_TIMEOUT_MS';
const WHOLE_MS_PATTERN = /^[1-9][0-9]*$/;

/**
 * The cold-restart readiness budget. ASK_EVAL_COLD_READY_TIMEOUT_MS exists so
 * the exit tests can spend it in milliseconds; it is unset in every real run
 * and must be a whole number of milliseconds when set.
 */
export function coldReadyTimeoutMs(env: Env) {
  const value = env[COLD_READY_TIMEOUT_SETTING];
  if (value === undefined || value === '') return COLD_RESTART_READY_TIMEOUT_MS;
  if (!WHOLE_MS_PATTERN.test(value))
    throw new Error(
      `${COLD_READY_TIMEOUT_SETTING} must be a whole number of milliseconds`,
    );
  return Number(value);
}
/** A request is never given less than this, so a tiny budget still aborts. */
export const PROFILE_SCHEMA_VERSION = 1;
export const PROFILES_DIR = fileURLToPath(
  new URL('../../deploy/llama/profiles', import.meta.url),
);
const PROFILE_FILE_SUFFIX = '.json';
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/**
 * A reviewed runtime profile (deploy/llama/profiles/<name>.json): what the
 * launcher starts llama-server with. `contextTokens` is the SERVER context; it
 * is not the gateway's per-request budget (SELECTOR_CONTEXT_TOKENS).
 */
export interface LlamaProfile {
  schemaVersion: number;
  name: string;
  backend: typeof RUNTIME_LLAMA;
  ggufFile: string;
  ggufSha256: string;
  alias: string;
  template: string;
  templateSha256: string;
  contextTokens: number;
  parallelSlots: number;
  gpuLayers: number;
  priority: string;
}

type FieldCheck = (value: unknown) => boolean;
const isText: FieldCheck = (value) => typeof value === 'string' && value !== '';
const isCount: FieldCheck = (value) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;
const isCountOrZero: FieldCheck = (value) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isSha256: FieldCheck = (value) =>
  typeof value === 'string' && SHA256_PATTERN.test(value);
const PROFILE_FIELDS: Record<
  Exclude<keyof LlamaProfile, 'schemaVersion'>,
  FieldCheck
> = {
  name: isText,
  backend: (value) => value === RUNTIME_LLAMA,
  ggufFile: isText,
  ggufSha256: isSha256,
  alias: isText,
  template: isText,
  templateSha256: isSha256,
  contextTokens: isCount,
  parallelSlots: isCount,
  gpuLayers: isCountOrZero,
  priority: isText,
};

/** Validates one profile strictly: no unknown or missing field, one version. */
export function parseLlamaProfile(value: unknown): LlamaProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('a profile must be a JSON object');
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== PROFILE_SCHEMA_VERSION)
    throw new Error(
      `schemaVersion must be ${PROFILE_SCHEMA_VERSION}, not ${String(record.schemaVersion)}`,
    );
  for (const key of Object.keys(record))
    if (key !== 'schemaVersion' && !(key in PROFILE_FIELDS))
      throw new Error(`unknown field ${key}`);
  for (const [field, valid] of Object.entries(PROFILE_FIELDS))
    if (!valid(record[field]))
      throw new Error(`${field} is ${field in record ? 'invalid' : 'missing'}`);
  return record as unknown as LlamaProfile;
}

/** Every reviewed profile in the directory; a bad file names itself. */
export function loadLlamaProfiles(dir: string = PROFILES_DIR): LlamaProfile[] {
  const profiles: LlamaProfile[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(PROFILE_FILE_SUFFIX)) continue;
    try {
      profiles.push(
        parseLlamaProfile(JSON.parse(readFileSync(join(dir, file), 'utf8'))),
      );
    } catch (error) {
      throw new Error(
        `profile ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const aliases = new Set(profiles.map(({ alias }) => alias));
  if (aliases.size !== profiles.length)
    throw new Error('two profiles name the same alias');
  return profiles;
}

/**
 * The identity every phase is compared with: the reviewed digests and the
 * SHA-256 of the profile file, the digest the launcher records.
 */
export function reviewedDigests(
  profile: LlamaProfile,
  dir: string = PROFILES_DIR,
): ReviewedDigests {
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(PROFILE_FILE_SUFFIX)) continue;
    const bytes = readFileSync(join(dir, file));
    if (
      parseLlamaProfile(JSON.parse(bytes.toString('utf8'))).name !==
      profile.name
    )
      continue;
    return {
      name: profile.name,
      ggufSha256: profile.ggufSha256,
      templateSha256: profile.templateSha256,
      profileSha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }
  throw new Error(`no profile file for ${profile.name}`);
}

export function profileByName(name: string, dir?: string): LlamaProfile {
  const profile = loadLlamaProfiles(dir).find((entry) => entry.name === name);
  if (!profile) throw new Error(`no reviewed profile named ${name}`);
  return profile;
}

/** The profile the alias under test must run with; null = none reviewed. */
export function expectedProfileFor(
  alias: string,
  profiles: readonly LlamaProfile[] = loadLlamaProfiles(),
): LlamaProfile | null {
  return profiles.find((profile) => profile.alias === alias) ?? null;
}
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * The reviewed profile for the alias, or why there is none: a corrupt file or
 * an unknown alias is a failure, never a throw and never a guess.
 */
export function loadReviewedProfile(
  alias: string,
  dir?: string,
): { profile: LlamaProfile | null; failure: string | null } {
  try {
    const profile = expectedProfileFor(alias, loadLlamaProfiles(dir));
    return profile
      ? { profile, failure: null }
      : { profile: null, failure: `no reviewed profile names alias ${alias}` };
  } catch (error) {
    return { profile: null, failure: errorMessage(error) };
  }
}

/**
 * The reviewed profile is the expected identity: a weights flag or an alias
 * digest that conflicts with it is refused before anything is restarted.
 */
export function reviewedIdentityFailures({
  alias,
  profile,
  weightsFlag,
}: {
  alias: string;
  profile: LlamaProfile | null;
  weightsFlag: string | null;
}) {
  if (!profile) return [`no reviewed profile names alias ${alias}`];
  const failures: string[] = [];
  const aliasDigest = ALIAS_DIGEST_PATTERN.exec(alias)?.[1] ?? null;
  if (aliasDigest !== profile.ggufSha256)
    failures.push(
      `the alias digest ${aliasDigest ?? 'none'} differs from the reviewed profile weights ${profile.ggufSha256}`,
    );
  if (weightsFlag !== null && weightsFlag !== profile.ggufSha256)
    failures.push(
      `--weights-sha256 ${weightsFlag} conflicts with the reviewed profile weights ${profile.ggufSha256}`,
    );
  return failures;
}

/**
 * The reviewed profile for a run, or the one sentence that refuses it: a
 * corrupt file, an unknown alias or a conflicting weights flag. Never throws.
 */
export function reviewedProfileRefusal({
  alias,
  weightsFlag,
  dir,
}: {
  alias: string;
  weightsFlag: string | null;
  dir?: string;
}): { profile: LlamaProfile | null; refusal: string | null } {
  const { profile, failure } = loadReviewedProfile(alias, dir);
  const failures = [
    ...(failure ? [failure] : []),
    ...reviewedIdentityFailures({ alias, profile, weightsFlag }),
  ];
  return {
    profile,
    refusal: failures.length
      ? `the reviewed profile refuses this run: ${[...new Set(failures)].join('; ')}`
      : null,
  };
}

/** What the running process reports against the reviewed profile. */
export function instanceIdentityFailures(
  profile: LlamaProfile | null,
  instance: Instance | null,
) {
  if (!profile) return ['no reviewed profile to compare the process with'];
  if (!instance) return ['no process evidence to compare with the profile'];
  const failures: string[] = [];
  if (instance.ggufSha256 !== profile.ggufSha256)
    failures.push(
      `the process runs weights ${instance.ggufSha256 ?? 'not reported'}, not the reviewed ${profile.ggufSha256}`,
    );
  if (instance.templateSha256 !== profile.templateSha256)
    failures.push(
      `the process uses template ${instance.templateSha256 ?? 'not reported'}, not the reviewed ${profile.templateSha256}`,
    );
  return failures;
}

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

/**
 * A llama-server call (GET); null when it failed. `budgetMs` is the time the
 * caller has left: the request never outlives it.
 */
export type LlamaApi = (path: string, budgetMs?: number) => Promise<unknown>;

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
  return (path, budgetMs) =>
    callOllama({
      url,
      path,
      headers: { Authorization: `Bearer ${key}` },
      fetchImpl,
      timeoutMs:
        budgetMs === undefined ? timeoutMs : Math.min(timeoutMs, budgetMs),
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
  /** SHA-256 of the GGUF the launcher started, when it reports one. */
  ggufSha256?: string;
  /** SHA-256 of the chat template and of the profile the launcher used. */
  templateSha256?: string;
  profileSha256?: string;
  backend?: 'cpu' | 'gpu';
  /** Layers offloaded to the GPU, when the launcher reports them. */
  gpuLayers?: number;
}

const GGUF_SHA_PATTERN = /^[0-9a-f]{64}$/;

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
  const { ggufSha256, templateSha256, profileSha256, backend, gpuLayers } =
    body;
  const digest = (value: unknown) =>
    typeof value === 'string' && GGUF_SHA_PATTERN.test(value) ? value : null;
  return {
    pid,
    startTime: startTime.trim(),
    ...(digest(ggufSha256) ? { ggufSha256: digest(ggufSha256)! } : {}),
    ...(digest(templateSha256)
      ? { templateSha256: digest(templateSha256)! }
      : {}),
    ...(digest(profileSha256) ? { profileSha256: digest(profileSha256)! } : {}),
    ...(backend === 'cpu' || backend === 'gpu' ? { backend } : {}),
    ...(typeof gpuLayers === 'number' &&
    Number.isSafeInteger(gpuLayers) &&
    gpuLayers >= 0
      ? { gpuLayers }
      : {}),
  };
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

/** What /props lets us observe of the live process; null = not observable. */
export interface ObservedProfile {
  alias: string | null;
  contextTokens: number | null;
  parallelSlots: number | null;
}

export interface ExpectedProfile {
  contextTokens: number;
  parallelSlots: number;
}

const numberOrNull = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Alias, context and slot count from a /props body; missing fields are null. */
export function observedProfile(props: unknown): ObservedProfile {
  const settings =
    isRecord(props) && isRecord(props.default_generation_settings)
      ? props.default_generation_settings
      : null;
  return {
    alias:
      isRecord(props) && typeof props.model_alias === 'string'
        ? props.model_alias
        : null,
    contextTokens: numberOrNull(settings?.n_ctx),
    parallelSlots: isRecord(props) ? numberOrNull(props.total_slots) : null,
  };
}

/**
 * Differences between the live process and the reviewed profile. A server
 * that reports no context fails: the comparison is never skipped. The slot
 * count and alias are judged only when reported (the receipt requires them).
 */
export function profileFailures(
  props: unknown,
  alias: string,
  expected: ExpectedProfile,
) {
  const live = observedProfile(props);
  const failures: string[] = [];
  if (live.alias !== null && live.alias !== alias)
    failures.push(
      `the live server advertises model ${live.alias}, not ${alias}`,
    );
  if (live.contextTokens === null)
    failures.push(
      `the live server did not report its context, so ${expected.contextTokens} cannot be confirmed`,
    );
  else if (live.contextTokens !== expected.contextTokens)
    failures.push(
      `the live server runs context ${live.contextTokens}, not ${expected.contextTokens}`,
    );
  if (
    live.parallelSlots !== null &&
    live.parallelSlots !== expected.parallelSlots
  )
    failures.push(
      `the live server has ${live.parallelSlots} parallel slots, not ${expected.parallelSlots}`,
    );
  return failures;
}

export type RestartResult =
  | {
      ready: true;
      /** Restart command start until every check passed, within the budget. */
      ms: number;
      instance: { before: Instance; after: Instance };
      /** The live profile that was observed (null fields: not observable). */
      profile: ObservedProfile;
    }
  | { ready: false; error: string };

/** A restart judged against the reviewed profile; before and after stay apart. */
export type VerifiedRestart =
  | {
      ok: true;
      ms: number;
      instance: { before: Instance; after: Instance };
    }
  | { ok: false; error: string };

/**
 * The restart result checked on the instance that runs now (the typed
 * `after`): the weights and template it reports must be the reviewed ones.
 */
export function verifiedRestart(
  profile: LlamaProfile | null,
  result: RestartResult,
): VerifiedRestart {
  if (!result.ready) return { ok: false, error: result.error };
  const failures = instanceIdentityFailures(profile, result.instance.after);
  if (failures.length) return { ok: false, error: failures.join('; ') };
  return { ok: true, ms: result.ms, instance: result.instance };
}

/**
 * Probes the listener's process instance, runs the restart, then polls until
 * /health is ok, /v1/models lists the alias, /props shows the launcher profile
 * and the probe shows a new instance. One monotonic deadline covers every
 * step: each request and the probe get the remaining budget, no request starts
 * at or after expiry and a result that arrives after it is never accepted.
 * Without instance evidence, or with an unchanged instance, the restart is not
 * proven. The caller times the first request after this returns as cold,
 * separately from `ms`.
 */
export async function restartAndWait({
  restart,
  probe,
  api,
  alias,
  expectedProfile,
  timeoutMs,
  pollMs,
  sleep,
  now,
  secret,
}: {
  /** Gets the time left to the one deadline; it may not run past it. */
  restart: (budgetMs: number) => Promise<void>;
  /** The process instance that owns the exact model listener; null if unknown. */
  probe: (budgetMs: number) => Promise<Instance | null>;
  api: LlamaApi;
  alias: string;
  /** The reviewed profile of the alias; null = none, so nothing restarts. */
  expectedProfile: ExpectedProfile | null;
  timeoutMs: number;
  pollMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Removed from every error message. */
  secret?: string;
}): Promise<RestartResult> {
  // One absolute deadline from the very start: the first probe, the restart
  // hook and every poll draw on the same remaining time.
  const deadline = now() + timeoutMs;
  const left = () => deadline - now();
  const tooLate = (): RestartResult => ({
    ready: false,
    error: `llama-server was ready only after the ${timeoutMs} ms budget`,
  });
  const overran = (step: string): RestartResult => ({
    ready: false,
    error: `${step} finished after the ${timeoutMs} ms budget`,
  });
  if (!expectedProfile)
    return {
      ready: false,
      error: `no reviewed profile for the alias ${alias}; its server context cannot be checked`,
    };
  if (budgetSpent(timeoutMs))
    return overran('the budget before the first instance probe');
  const before = await probe(left());
  if (!before && budgetSpent(left()))
    return overran('the first instance probe');
  if (!before)
    return {
      ready: false,
      error: 'cold restart not proven: no instance evidence before the restart',
    };
  if (budgetSpent(left())) return overran('the first instance probe');
  const started = now();
  try {
    await restart(left());
  } catch (error) {
    const failure = `cold-restart command failed: ${error instanceof Error ? error.message : String(error)}`;
    return {
      ready: false,
      error: redactSecret(
        budgetSpent(left())
          ? `${failure} (the ${timeoutMs} ms budget was spent)`
          : failure,
        secret,
      ),
    };
  }
  if (budgetSpent(left())) return overran('the restart hook');
  let reached: 'health' | 'alias' = 'health';
  let late = false;
  let badProfile = '';
  let notNew = '';
  while (!budgetSpent(left())) {
    reached = 'health';
    const healthy = healthOk(await api('/health', left()));
    if (now() > deadline) {
      late = late || healthy;
      break;
    }
    if (healthy && !budgetSpent(left())) {
      reached = 'alias';
      const listed = Boolean(
        listedModels(await api('/v1/models', left()))?.includes(alias),
      );
      if (now() > deadline) {
        late = late || listed;
        break;
      }
      if (listed && !budgetSpent(left())) {
        const props = await api('/props', left());
        const failures = profileFailures(props, alias, expectedProfile);
        if (now() > deadline) {
          late = late || !failures.length;
          break;
        }
        badProfile = failures.join('; ');
        if (!failures.length && !budgetSpent(left())) {
          const after = await probe(left());
          const change = instanceChange(before, after);
          if (now() > deadline) {
            if (change.changed) return tooLate();
            break;
          }
          if (change.changed && after)
            return {
              ready: true,
              ms: Math.round(now() - started),
              instance: { before, after },
              profile: observedProfile(props),
            };
          notNew = change.changed ? '' : change.reason;
        }
      }
    }
    const remaining = left();
    if (budgetSpent(remaining)) break;
    await sleep(Math.min(pollMs, remaining));
  }
  if (notNew)
    return {
      ready: false,
      error: `llama-server is not a new process instance after the restart: ${notNew}`,
    };
  if (badProfile)
    return {
      ready: false,
      error: `llama-server runs a different profile than the launcher's after the restart: ${badProfile}`,
    };
  if (late) return tooLate();
  return {
    ready: false,
    error:
      reached === 'alias'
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
    // execFile reads a timeout of 0 as "none": a spent budget never runs.
    const timeout = wholeBudgetMs(timeoutMs);
    if (timeout === null)
      return reject(new Error(`the ${timeoutMs} ms budget is spent`));
    execFileImpl(file, [...args], { timeout, windowsHide: true }, (error) => {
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
    });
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
    const timeout = wholeBudgetMs(timeoutMs);
    if (timeout === null) return resolve(null);
    execFileImpl(
      file,
      [...args],
      { timeout, windowsHide: true },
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
