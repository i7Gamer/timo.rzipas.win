import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { promisify } from 'node:util';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Locale } from '../../src/i18n';
import {
  CLIENT_TIMEOUT,
  facts,
  validateResult,
  type AskResult,
} from '../../src/lib/ask/catalog.ts';
import { corpusVersion } from '../../src/lib/ask/version.ts';
import { graniteRanker } from '../../services/ask/granite.ts';
import {
  graniteLocal,
  localPorts,
  LOOPBACK,
} from '../../services/ask/local-profile.ts';
import {
  ollamaThreads,
  SELECTOR_CONTEXT_TOKENS,
  selectWithOllama,
  setOllamaCallListener,
  type OllamaCall,
} from '../../services/ask/ollama.ts';
import {
  historyTurns,
  parseQuestionSet,
  type HistoryEntry,
} from './question-set.ts';
import { missReason, missReasonCounts } from './miss-reason.ts';
import { assertRankerCorpus } from './ranker-check.ts';
import { askModel, prepareQuestion } from '../../services/ask/selection.ts';
import {
  createGateway,
  MODEL_CALLS_HEADER,
} from '../../services/ask/server.ts';
import {
  approvedAnswers,
  approvedExpectation,
} from './approved-expectations.ts';
import { expectationsLabel, runIdentity } from './identity.ts';
import {
  checkoutStatus,
  describeSuite,
  directRouteEvidence,
  fixtureKey,
  ollamaBackend,
  ollamaContext,
  ollamaWeightBlob,
  runningImage,
  withExtras,
  type Backend,
  type PhaseEvidence,
  buildPhaseRecord,
  type PhaseName,
  type ProfileEvidence,
  type RunningImage,
} from './receipt.ts';
import { latencyLines, latencyReport } from './latency.ts';
import {
  collectorFor,
  confirmReset,
  dockerCommand,
  FORWARDED_URL_FLAG,
  ipcRouteControl,
  ROUTE_CONTROL_FLAG,
  ROUTE_CONTROL_IPC,
} from './release-route.ts';
import { ATTEMPT_FLAG, CANDIDATE_FLAG } from './release-run.ts';
import { assertReleaseSuite } from './suite-selection.ts';
import { observeFrontend } from './site-pages.ts';
import { browserRequest, identityFromEnvironment } from './transport.ts';
import heldOut from './held-out.json' with { type: 'json' };
import paraphrases from './paraphrases.json' with { type: 'json' };
import questions from './questions.json' with { type: 'json' };
import routing from './routing.json' with { type: 'json' };
import { assertRoutingExpectations } from '../../src/lib/ask/routing-gate.ts';
import {
  callTimings,
  coldGate,
  type GateRow,
  coldPreferenceNotes,
  gateLabel,
  MODEL_GATE,
  modelGate,
  publishedPortMatches,
  RECOVERY_DEADLINE_MS,
  selectorDeadlineFromEnv,
  type ColdMeasurement,
  type ColdProbe,
  type RecoverySample,
  type Residency,
  warmupState,
} from './gate.ts';
import { finalSetKeys } from './final-set.ts';
import { startCuttableProxy } from './ollama-proxy.ts';
import { runScopedRecovery } from './recovery.ts';
import {
  coldRestartCommand,
  coldUnavailableReason,
  COLD_RESTART_POLL_MS,
  COLD_RESTART_COMMAND_TIMEOUT_MS,
  coldReadyTimeoutMs,
  gatewayModelFailures,
  instanceProbeCommand,
  type Instance,
  llamaApi,
  observedProfile,
  llamaIdentity,
  reviewedDigests,
  modelSettingsEnv,
  modelSettings,
  readApiKey,
  verifiedRestart,
  reviewedProfileRefusal,
  restartAndWait,
  runInstanceProbe,
  runRestartCommand,
  safeAskEnvironment,
  withGatewayUrl,
} from './llama-server.ts';
import {
  callOllama,
  composeServices,
  flagValue,
  ollamaIdentity,
  ollamaSettings,
  recoveryPlan,
  type RecoveryPlan,
  unloadModel as unloadOllamaModel,
} from './remote-ollama.ts';

const LEXICAL_TIMEOUT_MS = 6_000;
const PRIME_TIMEOUT_MS = 45_000;
const WARM_PERCENTILE = 0.95;
const HTTP_STARTUP_TIMEOUT_MS = 30_000;
const HTTP_POLL_INTERVAL_MS = 500;
const PACKAGED_RETRIEVAL_QUOTA = 4;
const execFileAsync = promisify(execFile);
// Docker is run through this seam so the release entry point can be tested
// against a fake; ASK_EVAL_DOCKER_SCRIPT is unset in every real run.
const docker = dockerCommand(process.env);
const dockerExec = (args: string[]) =>
  execFileAsync(docker.file, [...docker.prefix, ...args]);
const ROUTE_ACK_TIMEOUT_MS = 10_000;
const PACKAGED_COLD_QUESTION = 'Which project used Flask?';
const PACKAGED_WARM_FIXTURES: Fixture[] = [
  {
    suite: 'packaged-warm',
    locale: 'en',
    question: 'Can you point me to a project where Timo used Python and Flask?',
    status: 'answer',
    acceptableIds: [['spotify-python']],
    expectedMode: 'local',
    requiresModelCall: true,
  },
  {
    suite: 'packaged-warm',
    locale: 'de',
    question: 'In welchem Projekt hat Timo Python und Flask eingesetzt?',
    status: 'answer',
    acceptableIds: [['spotify-python']],
    expectedMode: 'local',
    requiresModelCall: true,
  },
  {
    suite: 'packaged-abstention',
    locale: 'en',
    question: 'What is the capital of Canada?',
    status: 'unknown',
    acceptableIds: [[]],
    expectedMode: 'local',
  },
];
// Questions only the local model answers, in both languages. The gate needs a
// correct local answer for each of them.
const MODEL_SENTINELS: Fixture[] = [
  {
    suite: 'sentinel',
    locale: 'en',
    question: 'How does SpotifyTracker recover missed plays?',
    status: 'answer',
    acceptableIds: [['spotify-recovery']],
    expectedMode: 'local',
    requiresModelCall: true,
  },
  {
    suite: 'sentinel',
    locale: 'de',
    question: 'Wie trägt SpotifyTracker verpasste Wiedergaben nach?',
    status: 'answer',
    acceptableIds: [['spotify-recovery']],
    expectedMode: 'local',
    requiresModelCall: true,
  },
];
/** Spacing that keeps recovery polling inside the normal gateway quota. */
const RECOVERY_POLL_MS = 12_000;
const UNLOAD_TIMEOUT_MS = 15_000;
const COMPOSE_FILE = 'deploy/docker-compose.ask.yml';
/** Longer than the gateway's own warm-up timeout. */
const WARMUP_WAIT_MS = 150_000;
const httpFlag = process.argv.indexOf('--http');
const httpUrl = httpFlag < 0 ? undefined : process.argv[httpFlag + 1];
if (httpFlag >= 0 && (!httpUrl || httpUrl.startsWith('--')))
  throw new Error('--http requires a base URL');
const httpOrigin = httpUrl ? new URL(httpUrl).origin : undefined;
const resetProjectFlag = process.argv.indexOf('--reset-compose-project');
const resetProject =
  resetProjectFlag < 0 ? undefined : process.argv[resetProjectFlag + 1];
const COMPOSE_PROJECT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
if (resetProjectFlag >= 0) {
  if (
    !resetProject ||
    resetProject.startsWith('--') ||
    !COMPOSE_PROJECT_PATTERN.test(resetProject)
  )
    throw new Error(
      '--reset-compose-project requires a valid Compose project name',
    );
  if (!httpOrigin || !LOOPBACK_HOSTS.has(new URL(httpOrigin).hostname))
    throw new Error(
      '--reset-compose-project is limited to loopback --http URLs',
    );
}
const coldOnly = process.argv.includes('--cold-only');
const warmOnly = process.argv.includes('--warm-only');
const suiteOnly = process.argv.includes('--suite-only');
if ([coldOnly, warmOnly, suiteOnly].filter(Boolean).length > 1)
  throw new Error('Choose one of --cold-only, --warm-only, or --suite-only');
if ((coldOnly || warmOnly || suiteOnly) && !httpOrigin)
  throw new Error('The packaged check options require --http');
const gate = process.argv.includes('--gate');
const recovery = process.argv.includes('--recovery');
// A release phase credits only its own manifest; a suite switch changes
// nothing it credits, so it is refused before anything runs.
assertReleaseSuite(process.argv.slice(2));
// Recovery runs alone so earlier requests do not use up its quota.
if (recovery && (gate || coldOnly || warmOnly || suiteOnly))
  throw new Error('--recovery runs on its own');
const checkCold = !warmOnly && !suiteOnly && !recovery;
if ((gate || recovery) && !httpOrigin)
  throw new Error('--gate and --recovery require --http');
if (recovery && !resetProject)
  throw new Error(
    '--recovery verifies the stack and waits for warm-up and needs --reset-compose-project',
  );
const recoveryProxyUrl = flagValue(process.argv, '--recovery-proxy');
const recoveryProxyBind = flagValue(process.argv, '--recovery-proxy-bind');
if (!recovery && (recoveryProxyUrl || recoveryProxyBind))
  throw new Error('--recovery-proxy options need --recovery');
// Set by tests/ask/release.ts, which owns one forwarding route around both
// phases: the gateway reaches the model through that URL, and the recovery
// asks the release over IPC to cut and restore it.
const forwardedUrl = flagValue(process.argv, FORWARDED_URL_FLAG);
const routeIpc =
  flagValue(process.argv, ROUTE_CONTROL_FLAG) === ROUTE_CONTROL_IPC;
if (forwardedUrl && (recoveryProxyUrl || recoveryProxyBind))
  throw new Error(
    FORWARDED_URL_FLAG + ' and --recovery-proxy are two route owners; use one',
  );
if (routeIpc && !(recovery && process.send))
  throw new Error(
    ROUTE_CONTROL_FLAG +
      ' ipc needs --recovery and a parent that owns the route',
  );
const mode = httpOrigin
  ? 'http'
  : process.argv.includes('--index')
    ? 'index'
    : process.argv.includes('--lexical')
      ? 'lexical'
      : 'gateway';
const usesHttp = mode === 'http' || mode === 'gateway';
// The same settings the gateway reads. A local (loopback) Ollama runs in the
// Compose project's ollama container; a remote Ollama or a llama-server is
// called directly (llama-server only ever runs outside Compose).
const model = modelSettings(modelSettingsEnv(mode, process.env));
const llama = model.runtime === 'llama-server' ? model.llama : null;
const ollama = model.runtime === 'ollama' ? model.ollama : ollamaSettings({});
const modelServer = llama ? { ...llama, remote: true } : ollama;
const coldRestart = coldRestartCommand(process.argv);
const instanceProbe = instanceProbeCommand(process.argv);
// The reviewed profile is the expected identity. A missing or corrupt profile,
// or a weights flag that conflicts with it, stops the run before any restart.
const WEIGHTS_FLAG = '--weights-sha256';
const { profile: reviewedProfile, refusal: profileRefusal } = llama
  ? reviewedProfileRefusal({
      alias: llama.alias,
      weightsFlag: flagValue(process.argv, WEIGHTS_FLAG) ?? null,
    })
  : { profile: null, refusal: null };
const reviewed = llama ? { profile: reviewedProfile } : null;
if (llama && (coldRestart || gate || recovery) && profileRefusal) {
  // A structured refusal: one line and a report naming it, not a stack trace.
  const refusalReport = flagValue(process.argv, '--report');
  if (refusalReport)
    writeFileSync(
      refusalReport,
      JSON.stringify({ refused: profileRefusal }, null, 2) + '\n',
    );
  console.error(profileRefusal);
  process.exit(1);
}
if ((coldRestart || instanceProbe) && !llama)
  throw new Error(
    '--cold-restart-command and --instance-probe-command are for ASK_MODEL_RUNTIME=llama-server; Ollama is unloaded through its API',
  );
// Read once; sent only as a bearer header and never printed or recorded.
const llamaKey = llama ? readApiKey(llama.keyFile) : undefined;
// Under the release the parent owns the outage: a forwarder it cuts, or the
// pause of the pinned container it issues and records itself (never by name).
const recoveryRoute:
  | RecoveryPlan
  | { kind: 'forwarded'; gatewayUrl: string }
  | { kind: 'owned-pause' }
  | null =
  recovery && routeIpc
    ? forwardedUrl
      ? { kind: 'forwarded', gatewayUrl: forwardedUrl }
      : { kind: 'owned-pause' }
    : recovery
      ? recoveryPlan({
          settings: modelServer,
          proxyUrl: recoveryProxyUrl,
          bind: recoveryProxyBind,
          urlSetting: llama ? 'ASK_LLAMA_URL' : 'ASK_OLLAMA_URL',
        })
      : null;
// During a proxied run the gateway talks to the proxy, not to the model.
const gatewayModel =
  recoveryRoute?.kind === 'proxy' || recoveryRoute?.kind === 'forwarded'
    ? withGatewayUrl(model, recoveryRoute.gatewayUrl)
    : forwardedUrl
      ? withGatewayUrl(model, forwardedUrl)
      : model;
const baseline = process.argv.includes('--baseline');
const expectationsVersion = expectationsLabel(baseline);
const reportFlag = process.argv.indexOf('--report');
const reportPath = reportFlag < 0 ? undefined : process.argv[reportFlag + 1];
if (reportFlag >= 0 && (!reportPath || reportPath.startsWith('--')))
  throw new Error('--report requires a file path');
if (mode === 'gateway' && !graniteLocal)
  throw new Error(
    'Set ASK_GRANITE=local to exercise the native gateway and Granite fallback',
  );

const rankPortFlag = process.argv.indexOf('--rank-port');
const rankPort =
  rankPortFlag === -1 ? undefined : Number(process.argv[rankPortFlag + 1]);
const MAX_PORT = 65_535;
if (
  rankPort !== undefined &&
  (!Number.isInteger(rankPort) || rankPort < 1 || rankPort > MAX_PORT)
)
  throw new Error('--rank-port requires a valid TCP port');
const rankWithGranite = graniteRanker(rankPort);
const RANKER_CHECK_TIMEOUT_MS = 5_000;
if (mode === 'gateway')
  await assertRankerCorpus(
    rankWithGranite,
    AbortSignal.timeout(RANKER_CHECK_TIMEOUT_MS),
  );
let coldMeasurement: ColdMeasurement | null = null;

type Fixture = {
  suite: string;
  locale: string;
  question: string;
  status: string;
  acceptableIds: string[][];
  expectedMode?: AskResult['mode'];
  /** The gateway must report at least one model call for this case. */
  requiresModelCall?: boolean;
  id?: string;
  family?: string;
  category?: string;
  history?: HistoryEntry[];
  /** True when approved-answers.json replaced the fixture's own expectation. */
  expectationOverlay?: boolean;
};
const basicFixtures = (
  suite: string,
  entries: readonly {
    locale: string;
    question: string;
    status: string;
    id?: string;
  }[],
): Fixture[] =>
  entries.map(({ id, ...fixture }) => ({
    ...fixture,
    suite,
    acceptableIds: [id ? [id] : []],
  }));
const original = basicFixtures('original', questions);
const extra = basicFixtures('paraphrases', paraphrases);
const suite = [
  ...original,
  ...extra,
  ...heldOut.map((fixture) => ({ ...fixture, suite: 'held-out' })),
];
const misses = new Set([
  'Was verhindert in SpotifyTracker nach einer langen Pause doppelte Wiedergaben?',
  'Which parts of SpotifyTracker did Timo rebuild, and what technology did he use?',
  'Which methods can the thesis tool use to analyse a schedule?',
]);
// --questions <file> adds a reviewed question-set file (e.g. the development
// or final held-out set) to the selected built-in suites. Extras append: they
// never replace the mandatory cases.
const questionsFlag = process.argv.indexOf('--questions');
const questionsFile =
  questionsFlag >= 0 ? process.argv[questionsFlag + 1] : undefined;
if (questionsFlag >= 0 && (!questionsFile || questionsFile.startsWith('--')))
  throw new Error('--questions requires a question-set file');
const selectedFixtures: Fixture[] = process.argv.includes('--routing')
  ? basicFixtures('routing', routing)
  : process.argv.includes('--misses')
    ? suite.filter(({ question }) => misses.has(question))
    : process.argv.includes('--paraphrases')
      ? extra
      : process.argv.includes('--original')
        ? original
        : suite;
const extraFixtures: Fixture[] = questionsFile
  ? parseQuestionSet(
      JSON.parse(readFileSync(questionsFile, 'utf8')),
      basename(questionsFile, extname(questionsFile)),
    )
  : [];
const baselineFixtures: Fixture[] = withExtras(selectedFixtures, extraFixtures);
const allFixtures = process.argv.includes('--answers')
  ? basicFixtures('approved-answers', approvedAnswers)
  : baselineFixtures.map((fixture) => {
      const update = baseline
        ? undefined
        : approvedExpectation(fixture.suite, fixture);
      return update
        ? {
            ...fixture,
            status: update.status,
            acceptableIds: [update.id ? [update.id] : []],
            expectationOverlay: true,
          }
        : fixture;
    });
const routingExpectations = allFixtures.filter(
  ({ suite }) => suite === 'routing',
);
if (routingExpectations.length && !baseline) {
  assertRoutingExpectations(routingExpectations);
}
// The gate's mandatory cases plus any reviewed extras; chosen once, before
// any phase runs, and the same for the gate and the recovery.
const gateFixtures: Fixture[] = withExtras(
  [...PACKAGED_WARM_FIXTURES, ...MODEL_SENTINELS],
  extraFixtures,
);
const fixtures =
  mode === 'http'
    ? coldOnly || recovery
      ? []
      : gate
        ? gateFixtures
        : warmOnly
          ? PACKAGED_WARM_FIXTURES
          : allFixtures
    : allFixtures;
if (process.argv.includes('--misses') && mode !== 'http' && !questionsFile)
  assert.equal(fixtures.length, misses.size);
// The cases a release run must cover, whatever flags or extras were given.
const requiredFixtureKeys = (
  mode === 'http' ? gateFixtures : withExtras(suite, extraFixtures)
).map(fixtureKey);
// Prints the required manifest and stops: nothing is contacted or run.
if (process.argv.includes('--manifest-only')) {
  console.log(JSON.stringify({ required: requiredFixtureKeys }));
  process.exit(0);
}

const compose = (...args: string[]) =>
  dockerExec(['compose', '-p', resetProject!, '-f', COMPOSE_FILE, ...args]);
const output = async (command: Promise<{ stdout: string }>) =>
  (await command.catch(() => ({ stdout: '' }))).stdout.trim();

if (mode === 'http') {
  const deadline = Date.now() + HTTP_STARTUP_TIMEOUT_MS;
  for (;;) {
    const ready = await fetch(new URL('/api/ask', httpOrigin!), {
      signal: AbortSignal.timeout(2_000),
    }).catch(() => undefined);
    if (ready?.status === 405) break;
    assert.ok(Date.now() < deadline, 'Ask gateway did not start through nginx');
    await delay(HTTP_POLL_INTERVAL_MS);
  }
}

let resetTargetVerified = false;
/** Refuses to touch a Compose project that does not serve the tested URL. */
async function verifyResetTarget() {
  if (resetTargetVerified || !resetProject) return;
  const published = await output(compose('port', 'website', '80'));
  const services = (await output(compose('config', '--services'))).split(/\s+/);
  assert.ok(
    publishedPortMatches(published, httpOrigin!) &&
      composeServices(modelServer).every((service) =>
        services.includes(service),
      ),
    `Compose project ${resetProject} does not publish ${httpOrigin}; refusing to restart it`,
  );
  const mismatches = gatewayModelFailures(
    await output(compose('exec', '-T', 'ask', 'printenv')),
    gatewayModel,
  );
  assert.ok(
    !mismatches.length,
    `Compose project ${resetProject}: ${mismatches.join('; ')}`,
  );
  resetTargetVerified = true;
}

/** The evaluator checkout's commit and state; a failed reading is unknown. */
async function checkoutIdentity() {
  const read = async (args: string[]) =>
    execFileAsync('git', args).then(
      ({ stdout }) => ({ ok: true, stdout: stdout.trim() }),
      () => ({ ok: false, stdout: '' }),
    );
  const head = await read(['rev-parse', 'HEAD']);
  return {
    commit: head.ok && head.stdout ? head.stdout : null,
    status: checkoutStatus(await read(['status', '--porcelain'])),
  };
}

/** The image a running Compose service was created from, as docker reports it. */
async function runningServiceImage(
  service: string,
): Promise<RunningImage | null> {
  if (!resetProject) return null;
  const id = await output(compose('ps', '-q', service));
  if (!id) return null;
  try {
    const container: unknown = JSON.parse(
      await output(dockerExec(['inspect', id])),
    );
    // The revision comes from the image the container runs, by its ID.
    const imageId = Array.isArray(container) ? container[0]?.Image : null;
    if (typeof imageId !== 'string') return null;
    const image: unknown = JSON.parse(
      await output(dockerExec(['image', 'inspect', imageId])),
    );
    return runningImage(container, image);
  } catch {
    return null;
  }
}

/** Build, model and resource identity recorded with every HTTP report. */
async function hostIdentity() {
  const checkout = await checkoutIdentity();
  const identity: Record<string, unknown> = {
    commit: checkout.commit,
    checkoutStatus: checkout.status,
    modelRuntime: model.runtime,
    model: llama ? llama.alias : ollama.model,
    // The pin the gateway checks before every call.
    modelDigest: llama ? llama.aliasDigest : ollama.digest,
    coldRestartCommandSet: Boolean(coldRestart),
    instanceProbeCommandSet: Boolean(instanceProbe),
    contextTokens: SELECTOR_CONTEXT_TOKENS,
    budgets: MODEL_GATE,
    warmMethod:
      (checkCold
        ? 'cold probe first, then the cases on the loaded model'
        : 'cases on the current model state, no cold probe') +
      (resetProject ? '; after each restart, wait for gateway warm-up' : ''),
    gatewayResets: resetProject
      ? `restart ask every ${PACKAGED_RETRIEVAL_QUOTA} requests`
      : 'none',
  };
  if (resetProject) {
    identity.composeProject = resetProject;
    identity.images = await output(compose('images', '--format', 'json'));
    identity.askEnvironment = safeAskEnvironment(
      (await output(compose('exec', '-T', 'ask', 'printenv'))).split('\n'),
    );
    identity.docker = await output(
      dockerExec(['info', '--format', 'cpus={{.NCPU}} memory={{.MemTotal}}']),
    );
  } else {
    identity.ollamaThreads = ollamaThreads(process.env);
  }
  // Host, version and digest as the running Ollama reports them.
  identity.ollama =
    !llama && (ollama.remote || resetProject)
      ? await ollamaIdentity(ollama, ollamaApi)
      : null;
  // Runtime, host, alias and build of llama-server, as it reports them.
  identity.llama =
    llama && llamaKey
      ? await llamaIdentity(llama, llamaApi({ url: llama.url, key: llamaKey }))
      : null;
  return identity;
}

/**
 * HTTP readiness is not warm inference: with ASK_WARMUP=on the gateway
 * answers 503 until its warm-up ends, so wait for the log line.
 */
async function waitForWarmGateway() {
  const warmup = await output(
    compose('exec', '-T', 'ask', 'printenv', 'ASK_WARMUP'),
  );
  if (warmup !== 'on') return;
  const deadline = Date.now() + WARMUP_WAIT_MS;
  for (;;) {
    const state = warmupState(
      await output(compose('logs', '--no-log-prefix', 'ask')),
    );
    assert.notEqual(state, 'failed', 'Ask gateway warm-up failed');
    if (state === 'ready') return;
    assert.ok(Date.now() < deadline, 'Ask gateway warm-up did not finish');
    await delay(HTTP_POLL_INTERVAL_MS);
  }
}

/** Restarts the gateway and returns the milliseconds until it is ready. */
async function resetPackagedGateway() {
  if (!resetProject) return null;
  await verifyResetTarget();
  const restarted = performance.now();
  await compose('restart', 'ask');
  const deadline = Date.now() + HTTP_STARTUP_TIMEOUT_MS;
  for (;;) {
    const ready = await fetch(new URL('/api/ask', httpOrigin!), {
      signal: AbortSignal.timeout(2_000),
    }).catch(() => undefined);
    if (ready?.status === 405) {
      await waitForWarmGateway();
      return Math.round(performance.now() - restarted);
    }
    assert.ok(
      Date.now() < deadline,
      'Ask gateway did not restart through nginx',
    );
    await delay(HTTP_POLL_INTERVAL_MS);
  }
}

/** When the gateway container last started; null when it cannot be read. */
async function askStartedAt() {
  const id = await output(compose('ps', '-q', 'ask'));
  if (!id) return null;
  return (
    (await output(dockerExec(['inspect', '-f', '{{.State.StartedAt}}', id]))) ||
    null
  );
}

let quotaResetConfirmed = false;
/**
 * The recovery's own full quota: the gate may have used the last window, so
 * the gateway restarts once, here, before the baseline (never between the
 * outage and the restore), and the restart is confirmed by its start time.
 */
async function resetQuotaForRecovery() {
  const before = await askStartedAt();
  await resetPackagedGateway();
  const confirmed = confirmReset(before, await askStartedAt());
  assert.ok(
    confirmed.ok,
    'the gateway quota reset before the recovery baseline was not confirmed: ' +
      confirmed.reason,
  );
  quotaResetConfirmed = true;
}

let siteModes: Awaited<ReturnType<typeof observeFrontend>> | undefined;
/**
 * The mode of the built site's own pages per locale; never the API's answer
 * mode, which says nothing about whether a visitor sees the Ask panel.
 */
async function siteModesOnce() {
  siteModes ??=
    mode === 'http' && httpOrigin
      ? await observeFrontend({ origin: httpOrigin })
      : { en: null, de: null };
  return siteModes;
}

let browser: ReturnType<typeof identityFromEnvironment> | undefined;
/**
 * The Host and Origin a visitor's browser sends. The transport stays the
 * (loopback) --http URL; the identity is the candidate's own ASK_ORIGIN.
 */
async function browserIdentityOnce() {
  browser ??= identityFromEnvironment(
    httpOrigin!,
    resetProject
      ? await output(compose('exec', '-T', 'ask', 'printenv'))
      : null,
  );
  return browser;
}

/** One gateway request over HTTP; the model-call count comes from its header. */
async function postAsk(
  question: string,
  locale: Locale,
  history: ReturnType<typeof historyTurns> = [],
  /** Time left to a caller's deadline; the request never outlives it. */
  budgetMs = CLIENT_TIMEOUT,
) {
  const started = performance.now();
  try {
    const response = await browserRequest({
      transport: new URL(httpOrigin!),
      identity: await browserIdentityOnce(),
      method: 'POST',
      body: JSON.stringify({
        question,
        locale,
        ...(history.length ? { history } : {}),
      }),
      timeoutMs: Math.min(CLIENT_TIMEOUT, budgetMs),
    });
    let body: unknown = null;
    try {
      body = JSON.parse(response.text);
    } catch {
      /* a non-JSON body stays null */
    }
    const header = response.headers[MODEL_CALLS_HEADER.toLowerCase()];
    const reported = Number(header);
    return {
      httpStatus: response.status as number | null,
      body,
      modelCalls:
        typeof header === 'string' && Number.isInteger(reported)
          ? reported
          : null,
      ms: performance.now() - started,
    };
  } catch (error) {
    return {
      httpStatus: null,
      body: null,
      modelCalls: null,
      ms: performance.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The English Flask question as a visitor probe, with diagnostics. */
async function probeVisitor(): Promise<ColdProbe> {
  const response = await postAsk(PACKAGED_COLD_QUESTION, 'en');
  const result = validateResult(response.body, 'en', corpusVersion);
  const probe: ColdProbe = {
    httpStatus: response.httpStatus,
    status: result?.status ?? 'outage',
    mode: result?.mode ?? null,
    ids: result?.claims.map(({ id }) => id) ?? [],
    citations: result?.sources ?? [],
    modelCalls: response.modelCalls,
    ms: Math.round(response.ms),
    ...('error' in response ? { error: response.error } : {}),
  };
  console.log('probe', JSON.stringify(probe));
  return probe;
}

/** Calls a local Ollama through the `ask` container, which shares its loopback. */
async function composeOllamaApi(path: string, body?: object) {
  const script =
    'fetch(process.argv[1], process.argv[2] ? {method: "POST", ' +
    'headers: {"Content-Type": "application/json"}, body: process.argv[2]} : {})' +
    '.then(async (r) => console.log(JSON.stringify(await r.json().catch(() => null))))';
  const text = await output(
    compose(
      'exec',
      '-T',
      'ask',
      'node',
      '-e',
      script,
      ollama.url + path,
      body ? JSON.stringify(body) : '',
    ),
  );
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** The configured Ollama: remote is called directly, local through Compose. */
async function ollamaApi(path: string, body?: object) {
  return ollama.remote
    ? callOllama({ url: ollama.url, path, body })
    : composeOllamaApi(path, body);
}

/**
 * Unloads the selector model (`keep_alive: 0`) and waits until /api/ps no
 * longer lists it. Anything but a clean /api/ps reading that omits the model
 * is not cold.
 */
const unloadModel = (): Promise<Residency> =>
  unloadOllamaModel({
    api: ollamaApi,
    model: ollama.model,
    timeoutMs: UNLOAD_TIMEOUT_MS,
    pollMs: HTTP_POLL_INTERVAL_MS,
    sleep: (ms) => delay(ms),
    now: Date.now,
  });

/**
 * llama-server never unloads its model, so cold is a process restart: probe
 * the listener's process instance, run the hook, wait for /health, the alias
 * and a new instance (changed pid and start time). A restart that left the
 * same instance running is not cold. The restarted process is not resident
 * before its first request.
 */
async function restartLlamaServer(
  measurement: ColdMeasurement,
): Promise<Residency> {
  if (!llama || !llamaKey || !coldRestart || !instanceProbe) return 'unknown';
  const result = await restartAndWait({
    restart: (budgetMs) =>
      runRestartCommand({
        ...coldRestart,
        timeoutMs: Math.min(COLD_RESTART_COMMAND_TIMEOUT_MS, budgetMs),
      }),
    probe: (budgetMs) =>
      runInstanceProbe({
        ...instanceProbe,
        timeoutMs: Math.min(COLD_RESTART_COMMAND_TIMEOUT_MS, budgetMs),
      }),
    api: llamaApi({ url: llama.url, key: llamaKey }),
    alias: llama.alias,
    expectedProfile: reviewed?.profile ?? null,
    timeoutMs: coldReadyTimeoutMs(process.env),
    pollMs: COLD_RESTART_POLL_MS,
    sleep: (ms) => delay(ms),
    now: () => performance.now(),
    secret: llamaKey,
  });
  const verified = verifiedRestart(reviewed?.profile ?? null, result);
  if (!verified.ok) {
    measurement.error = verified.error;
    return 'unknown';
  }
  measurement.runtimeRestartToReadyMs = verified.ms;
  measurement.instance = verified.instance;
  return 'unloaded';
}

/**
 * Cold path, three separate numbers: gateway startup-to-ready, the first
 * visitor request after ready, and a request after the model was unloaded
 * and proven absent. Failures are kept in the measurement as diagnostics.
 */
async function measureCold(): Promise<ColdMeasurement> {
  const measurement: ColdMeasurement = {
    residency: 'unknown',
    startupToReadyMs: null,
    postReady: null,
    cold: null,
  };
  const unavailable = coldUnavailableReason(model, {
    restart: Boolean(coldRestart),
    probe: Boolean(instanceProbe),
  });
  if (unavailable) {
    measurement.notMeasured = unavailable;
    return measurement;
  }
  if (!resetProject) {
    measurement.error =
      'a cold measurement needs --reset-compose-project to restart the gateway before unloading the model and proving it with /api/ps';
    return measurement;
  }
  try {
    measurement.startupToReadyMs = await resetPackagedGateway();
    measurement.postReady = await probeVisitor();
    measurement.residency = llama
      ? await restartLlamaServer(measurement)
      : await unloadModel();
    if (measurement.residency === 'unloaded') {
      measurement.cold = await probeVisitor();
      if (measurement.runtimeRestartToReadyMs !== undefined)
        measurement.restartToAnswerMs =
          measurement.runtimeRestartToReadyMs + measurement.cold.ms;
    }
  } catch (error) {
    measurement.error = error instanceof Error ? error.message : String(error);
  }
  console.log('cold measurement', JSON.stringify(measurement));
  return measurement;
}
if (mode === 'http' && checkCold) coldMeasurement = await measureCold();

if (mode !== 'index' && mode !== 'http') {
  const question = 'Where did Timo use Python and Flask?';
  const { candidates } = prepareQuestion(question, 'en');
  const primed = await askModel(
    selectWithOllama,
    question,
    'en',
    candidates,
    AbortSignal.timeout(PRIME_TIMEOUT_MS),
  );
  assert.ok(
    primed?.claims.some(({ id }) => id === 'spotify-python'),
    'could not prime the pinned selector',
  );
}

async function runGateway(
  question: string,
  locale: Locale,
  history: ReturnType<typeof historyTurns>,
) {
  let graniteRan = false;
  let qwenEvidenceIds: string[] = [];
  let selectorCalls = 0;
  const server = createGateway({
    rank: (...args) => {
      graniteRan = true;
      return rankWithGranite(...args);
    },
    select: (...args) => {
      selectorCalls += 1;
      qwenEvidenceIds = args[2].map(({ id }) => id);
      return selectWithOllama(...args);
    },
  });
  // Each fixture gets a new gateway quota while sharing the warm model and
  // native ranker. The request still goes through the production HTTP handler.
  server.listen(0, LOOPBACK);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const host = LOOPBACK + ':' + localPorts[locale];
  const body = JSON.stringify({
    question,
    locale,
    ...(history.length ? { history } : {}),
  });
  const start = performance.now();
  try {
    const response = await new Promise<{
      status: number;
      body: unknown;
      modelCalls: number | null;
    }>((resolve, reject) => {
      const req = request(
        {
          host: LOOPBACK,
          port,
          path: '/api/ask',
          method: 'POST',
          agent: false,
          signal: AbortSignal.timeout(CLIENT_TIMEOUT),
          headers: {
            Host: host,
            Origin: 'http://' + host,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        async (reply) => {
          try {
            reply.setEncoding('utf8');
            let text = '';
            for await (const chunk of reply) text += chunk;
            const reported = Number(
              reply.headers[MODEL_CALLS_HEADER.toLowerCase()],
            );
            resolve({
              status: reply.statusCode ?? 0,
              body: JSON.parse(text),
              modelCalls: Number.isInteger(reported) ? reported : null,
            });
          } catch (error) {
            reject(error);
          }
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    return {
      ...response,
      graniteRan,
      qwenEvidenceIds,
      selectorCalls,
      ms: performance.now() - start,
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** One evaluated case; the gate reads the GateRow part of it. */
type EvaluatedRow = GateRow & {
  key: string;
  modelCalls: number | null;
  qwenEvidenceIds: string[];
  question: string;
  expectedStatus: string;
  expectedIds: string[][];
  ids: string[];
  missReason: Parameters<typeof missReasonCounts>[0][number];
  [detail: string]: unknown;
};
const rows: EvaluatedRow[] = [];
let packagedRequestsSinceReset = 0;
if (mode === 'http' && resetProject && fixtures.length) {
  await resetPackagedGateway();
}
for (const fixture of fixtures) {
  const { question } = fixture;
  const locale = fixture.locale === 'de' ? 'de' : 'en';
  const history = historyTurns(fixture.history, locale);
  const { fallback, candidates, semanticPool, compound } = prepareQuestion(
    question,
    locale,
    history,
  );
  const lexicalCandidates = candidates.map(({ id }) => id);
  let actual: AskResult | null = fallback;
  let httpStatus: number | null = null;
  let graniteRan = false;
  let qwenEvidenceIds: string[] = [];
  // Selector calls and their raw model replies; unknown over HTTP, where the
  // gateway runs in another process.
  let selectorCalls: number | null = mode === 'http' ? null : 0;
  const ollamaCalls: OllamaCall[] = [];
  // Model calls the gateway reports for this request (X-Ask-Model-Calls).
  let modelCalls: number | null = null;
  setOllamaCallListener(
    mode === 'http' ? undefined : (call) => ollamaCalls.push(call),
  );
  const start = performance.now();
  let ms;
  if (mode === 'http') {
    if (
      resetProject &&
      packagedRequestsSinceReset >= PACKAGED_RETRIEVAL_QUOTA
    ) {
      await resetPackagedGateway();
      packagedRequestsSinceReset = 0;
    }
    if (resetProject) packagedRequestsSinceReset += 1;
    const response = await postAsk(question, locale, history);
    httpStatus = response.httpStatus;
    modelCalls = response.modelCalls;
    actual =
      httpStatus === 200
        ? validateResult(response.body, locale, corpusVersion)
        : null;
    ms = response.ms;
  } else if (mode === 'gateway') {
    const response = await runGateway(question, locale, history);
    httpStatus = response.status;
    modelCalls = response.modelCalls;
    ms = response.ms;
    graniteRan = response.graniteRan;
    qwenEvidenceIds = response.qwenEvidenceIds;
    selectorCalls = response.selectorCalls;
    actual =
      httpStatus === 200
        ? validateResult(response.body, locale, corpusVersion)
        : null;
    if (httpStatus === 200) assert.ok(actual, 'invalid gateway body');
  } else {
    if (mode === 'lexical' && candidates.length) {
      qwenEvidenceIds = lexicalCandidates;
      selectorCalls = 1;
      actual = await askModel(
        selectWithOllama,
        question,
        locale,
        candidates,
        AbortSignal.timeout(LEXICAL_TIMEOUT_MS),
        history,
        compound,
      ).catch(() => null);
    }
    ms = performance.now() - start;
  }
  if (actual) assert.ok(validateResult(actual, locale, corpusVersion));
  const ids = actual?.claims.map(({ id }) => id) ?? [];
  const matchingIds = fixture.acceptableIds.find(
    (expected) =>
      expected.length === ids.length &&
      expected.every((id) => ids.includes(id)),
  );
  const match =
    (mode !== 'http' || httpStatus === 200) &&
    actual?.status === fixture.status &&
    (!fixture.expectedMode || actual?.mode === fixture.expectedMode) &&
    Boolean(matchingIds);
  const route = graniteRan
    ? 'granite'
    : mode === 'http'
      ? actual?.mode === 'local'
        ? 'http-local'
        : actual
          ? 'http-index'
          : 'http-outage'
      : qwenEvidenceIds.length
        ? 'lexical'
        : fallback.status === 'unknown'
          ? mode === 'index' &&
            (lexicalCandidates.length || semanticPool.length)
            ? 'index-only'
            : 'no-evidence'
          : 'direct';
  setOllamaCallListener(undefined);
  const status = actual?.status ?? 'error';
  rows.push({
    key: fixtureKey(fixture),
    suite: fixture.suite,
    ...(fixture.id ? { id: fixture.id } : {}),
    ...(fixture.family ? { family: fixture.family } : {}),
    ...(fixture.category ? { category: fixture.category } : {}),
    locale,
    question,
    ...(fixture.history ? { history: fixture.history } : {}),
    expectationOverlay: Boolean(fixture.expectationOverlay),
    selectorCalls,
    ollamaCalls,
    modelCalls,
    requiresModelCall: Boolean(fixture.requiresModelCall),
    expectedStatus: fixture.status,
    expectedMode: fixture.expectedMode,
    expectedIds: fixture.acceptableIds,
    lexicalCandidates,
    semanticPool,
    graniteRan,
    qwenEvidenceIds,
    route,
    httpStatus,
    status,
    resultMode: actual?.mode ?? null,
    ids,
    citations: actual?.sources ?? [],
    expectedCitationIds: [
      ...new Set(
        (matchingIds ?? fixture.acceptableIds[0])
          .map((id) => facts.find((fact) => fact.id === id)?.sourceId)
          .filter((id): id is NonNullable<typeof id> => Boolean(id)),
      ),
    ],
    match,
    missReason: missReason({
      match,
      httpStatus,
      expectedStatus: fixture.status,
      status,
      expectedIds: fixture.acceptableIds,
      ids,
      pool: [...lexicalCandidates, ...semanticPool, ...qwenEvidenceIds],
    }),
    ms: Math.round(ms),
  });
}
const missReasons = missReasonCounts(rows.map(({ missReason }) => missReason));

const summary = [...new Set(rows.map(({ route }) => route))].map((route) => {
  const group = rows.filter((row) => row.route === route);
  const times = group
    .filter(({ qwenEvidenceIds, resultMode, status, modelCalls }) =>
      mode === 'http'
        ? resultMode === 'local' && status !== 'error' && (modelCalls ?? 0) > 0
        : qwenEvidenceIds.length > 0 && status !== 'error',
    )
    .map(({ ms }) => ms)
    .sort((a, b) => a - b);
  return {
    route,
    total: group.length,
    passed: group.filter(({ match }) => match).length,
    errors: group.filter(({ status }) => status === 'error').length,
    outages: usesHttp
      ? group.filter(
          ({ httpStatus }) => httpStatus === null || httpStatus !== 200,
        ).length
      : null,
    p95Ms: times.length
      ? times[Math.ceil(times.length * WARM_PERCENTILE) - 1]
      : null,
  };
});
console.log(
  mode,
  expectationsVersion,
  corpusVersion,
  rows.filter(({ match }) => match).length + '/' + rows.length,
);
console.table(summary);
console.log('miss reasons', missReasons);
if (process.argv.includes('--misses')) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  console.table(
    rows
      .filter(({ match }) => !match)
      .map(({ route, question, expectedStatus, expectedIds, status, ids }) => ({
        route,
        question,
        expected: [
          expectedStatus,
          expectedIds.map((set) => set.join('+')).join(' or '),
        ].join(' '),
        actual: [status, ...ids].join(' '),
      })),
  );
}
async function askOnce(
  question: string,
  budgetMs?: number,
): Promise<RecoverySample> {
  const response = await postAsk(question, 'en', [], budgetMs);
  const result =
    response.httpStatus === 200
      ? validateResult(response.body, 'en', corpusVersion)
      : null;
  return {
    httpStatus: response.httpStatus,
    mode: result?.mode ?? null,
    status: result?.status,
    ids: result?.claims.map(({ id }) => id) ?? [],
    citations: result?.sources.map(({ id }) => id) ?? [],
    modelCalls: response.modelCalls,
    ms: Math.round(response.ms),
  };
}

// Loss and recovery on one gateway process with its normal quota: Ollama is
// cut and restored, the gateway is never restarted during the outage. A local
// Ollama container is paused; a remote one is reached through an
// evaluator-owned proxy that is cut. The proxy must exist before the gateway
// warms up, so that plan restarts the gateway once first.
let recoveryReport: Record<string, unknown> | null = null;
if (recoveryRoute) {
  const route = recoveryRoute;
  // One scope: validation first (nothing acquired on a refusal), then the
  // proxy, closed on success, refusal, timeout or error.
  const report = await runScopedRecovery({
    validate: verifyResetTarget,
    startProxy: route.kind === 'proxy' ? () => startCuttableProxy(route) : null,
    prepare: resetQuotaForRecovery,
    controlFor: (proxy) =>
      route.kind === 'forwarded' || route.kind === 'owned-pause'
        ? ipcRouteControl(
            {
              send: (message, callback) =>
                process.send!(message, undefined, undefined, callback),
              on: (event, listener) => process.on(event, listener),
              off: (event, listener) => process.off(event, listener),
            },
            ROUTE_ACK_TIMEOUT_MS,
          )
        : proxy
          ? {
              cut: async () => proxy.cut(),
              restore: async () => proxy.restore(),
            }
          : {
              cut: async () => void (await compose('pause', 'ollama')),
              restore: async () => void (await compose('unpause', 'ollama')),
            },
    ask: (budgetMs) => askOnce(PACKAGED_COLD_QUESTION, budgetMs),
    now: () => performance.now(),
    sleep: (ms) => delay(ms),
    timeoutMs: RECOVERY_DEADLINE_MS,
    pollMs: RECOVERY_POLL_MS,
  });
  recoveryReport = {
    outage: route,
    quotaResetBeforeBaseline: quotaResetConfirmed,
    ...report,
  };
  console.log('recovery', JSON.stringify(recoveryReport));
}

const gateResult = gate
  ? modelGate(rows, checkCold ? coldMeasurement : null)
  : null;
if (gateResult) {
  console.log(gateLabel(gateResult));
  for (const failure of gateResult.failures) console.log(' - ' + failure);
  console.table(gateResult.counts);
  for (const line of latencyLines(
    latencyReport({
      warmP95Ms: gateResult.p95Ms,
      coldMs: coldMeasurement?.cold?.ms ?? null,
      coldRestartToAnswerMs: coldMeasurement?.restartToAnswerMs ?? null,
    }),
  ))
    console.log(line);
}
// --cold-only runs no rows, so its cold gate is enforced on its own.
const coldFailures =
  coldOnly && coldMeasurement ? coldGate(coldMeasurement) : [];
if (coldOnly) {
  console.log(
    coldFailures.length ? 'cold gate FAILED' : 'cold gate passed',
    coldMeasurement ? JSON.stringify(coldMeasurement) : '',
  );
  for (const failure of coldFailures) console.log(' - ' + failure);
}
// A non-destructive look at the model process after the outage, so the
// recovery phase observes its own backend instead of inheriting the gate's.
let recoveryInstance: Instance | null = null;
if (recovery && llama && instanceProbe)
  recoveryInstance = await runInstanceProbe({
    ...instanceProbe,
    timeoutMs: COLD_RESTART_COMMAND_TIMEOUT_MS,
  });
const identity = usesHttp ? await hostIdentity() : null;
const benchmarkIdentity = runIdentity({
  version: expectationsVersion,
  files: { questions, paraphrases, heldOut },
  evaluated: fixtures,
});

// Lane 1: this run is one quota-isolated phase. It writes its own evidence;
// tests/ask/release.ts joins the gate and recovery phases into the receipt.
const phase: PhaseName | null = gate ? 'gate' : recovery ? 'recovery' : null;
/** The live server's own report of its profile; unreadable fields are null. */
async function observedLlamaProfile() {
  if (!llama || !llamaKey) return null;
  try {
    return observedProfile(
      await llamaApi({ url: llama.url, key: llamaKey })('/props'),
    );
  } catch {
    return observedProfile(null);
  }
}
/** The llama-server build the live process reports; null when unreadable. */
async function observedLlamaBuild() {
  if (!llama || !llamaKey) return null;
  try {
    const props = await llamaApi({ url: llama.url, key: llamaKey })('/props');
    return props && typeof props === 'object' && 'build_info' in props
      ? typeof props.build_info === 'string'
        ? props.build_info
        : null
      : null;
  } catch {
    return null;
  }
}
const phaseEvidence: PhaseEvidence | null =
  phase && usesHttp
    ? await (async () => {
        const after =
          phase === 'recovery'
            ? (recoveryInstance ?? undefined)
            : coldMeasurement?.instance?.after;
        const profileOf = reviewed?.profile ?? null;
        const claimed: Backend =
          flagValue(process.argv, '--backend-claim') === 'gpu' ? 'gpu' : 'cpu';
        const ps = llama ? null : await ollamaApi('/api/ps');
        const live = await observedLlamaProfile();
        const profile: ProfileEvidence = llama
          ? {
              requested: {
                alias: llama.alias,
                contextTokens: profileOf?.contextTokens ?? null,
                parallelSlots: profileOf?.parallelSlots ?? null,
              },
              observed: {
                alias: live?.alias ?? null,
                contextTokens: live?.contextTokens ?? null,
                parallelSlots: live?.parallelSlots ?? null,
              },
            }
          : {
              requested: { contextTokens: SELECTOR_CONTEXT_TOKENS },
              observed: { contextTokens: ollamaContext(ps, ollama.model) },
            };
        // A failed read stays null: it is never an empty (default) environment.
        const gatewayEnv = resetProject
          ? await compose('exec', '-T', 'ask', 'printenv')
              .then(({ stdout }) => stdout.trim())
              .catch(() => null)
          : null;
        return {
          phase,
          attemptId: flagValue(process.argv, ATTEMPT_FLAG),
          collector: collectorFor(process.env),
          requestedSha: flagValue(process.argv, CANDIDATE_FLAG) ?? null,
          checkout: await checkoutIdentity(),
          running: {
            site: await runningServiceImage('website'),
            gateway: await runningServiceImage('ask'),
          },
          target: {
            host: llama ? llama.host : ollama.host,
            runtime: model.runtime,
            // Requested (the launcher's profile) and observed (the live
            // server's report) stay separate; a field it did not report is
            // null, never filled from the request.
            profile,
            // llama-server: the cold restart produced a new process instance.
            launcherEvidence: llama && phase === 'gate' ? Boolean(after) : null,
          },
          // The reviewed profile is the expected identity: no override.
          template: llama
            ? {
                expectedSha256: profileOf?.templateSha256 ?? null,
                observedSha256: after?.templateSha256 ?? null,
              }
            : undefined,
          weights: llama
            ? {
                expectedSha256: profileOf?.ggufSha256 ?? null,
                observedSha256: after?.ggufSha256 ?? null,
                manifestDigest: null,
              }
            : {
                expectedSha256: flagValue(process.argv, WEIGHTS_FLAG) ?? null,
                observedSha256: ollamaWeightBlob(
                  await ollamaApi('/api/show', { model: ollama.model }),
                ),
                manifestDigest: ollama.digest.replace(/^sha256:/, ''),
              },
          backend: llama
            ? {
                claimed,
                observed: after?.backend ?? null,
                gpuLayers: after?.gpuLayers ?? null,
                instance: after
                  ? { pid: after.pid, startTime: after.startTime }
                  : null,
              }
            : {
                claimed,
                observed: ollamaBackend(ps, ollama.model),
                gpuLayers: null,
              },
          fixtures: {
            required: requiredFixtureKeys,
            attempted: rows.map(({ key }) => key),
            completed: rows
              .filter(({ httpStatus }) => httpStatus === 200)
              .map(({ key }) => key),
            matched: rows.filter(({ match }) => match).map(({ key }) => key),
          },
          suite: describeSuite(requiredFixtureKeys, finalSetKeys()),
          // One versioned record per phase; llama-server only (the Ollama
          // route has no process instance to record).
          ...(llama && phase
            ? {
                reviewed: profileOf ? reviewedDigests(profileOf) : null,
                record: buildPhaseRecord({
                  phase,
                  collector: collectorFor(process.env),
                  requestedSha: flagValue(process.argv, CANDIDATE_FLAG) ?? null,
                  running: {
                    site: await runningServiceImage('website'),
                    gateway: await runningServiceImage('ask'),
                  },
                  observedSite: await siteModesOnce(),
                  browser: (await browserIdentityOnce()).origin,
                  instance: after,
                  launcher: {
                    observed: Boolean(after),
                    build: await observedLlamaBuild(),
                  },
                  profileName: profileOf?.name ?? null,
                  requestedLayers: profileOf?.gpuLayers ?? null,
                  suite: describeSuite(requiredFixtureKeys, finalSetKeys()),
                }),
              }
            : {}),
          evaluatorTransport: mode,
          observedSite: await siteModesOnce(),
          routes: [...new Set(rows.map(({ route }) => route))].join(','),
          // Proved only without a fault-injection proxy on the route.
          directRoute: directRouteEvidence({
            proxied: Boolean(forwardedUrl || recoveryProxyUrl),
            host: llama ? llama.host : ollama.host,
            rows,
          }),
          deadline: { selectorMs: selectorDeadlineFromEnv(gatewayEnv) },
          calls: callTimings(rows),
          notes: coldMeasurement ? coldPreferenceNotes(coldMeasurement) : [],
          timings: {
            warmP95Ms: gateResult?.p95Ms ?? null,
            restartToReadyMs: coldMeasurement?.runtimeRestartToReadyMs ?? null,
            coldMs: coldMeasurement?.cold?.ms ?? null,
            coldRestartToAnswerMs: coldMeasurement?.restartToAnswerMs ?? null,
          },
          recovery: {
            recovered:
              typeof recoveryReport?.recovered === 'boolean'
                ? recoveryReport.recovered
                : null,
          },
          gatePassed: gateResult
            ? gateResult.passed &&
              Boolean(coldMeasurement) &&
              !coldGate(coldMeasurement!).length
            : null,
        };
      })()
    : null;

if (reportPath)
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        mode,
        usesHttp,
        expectationsVersion,
        corpusVersion,
        identity,
        benchmarkIdentity,
        coldMeasurement,
        coldFailures,
        gate: gateResult,
        recovery: recoveryReport,
        phaseEvidence,
        summary,
        missReasons,
        rows,
      },
      null,
      2,
    ) + '\n',
  );
if (mode === 'gateway' && rows.some(({ match }) => !match))
  process.exitCode = 1;
if (mode === 'http' && rows.some(({ match }) => !match)) process.exitCode = 1;
// Any run that took a cold measurement fails when that measurement does.
if (coldMeasurement && coldGate(coldMeasurement).length) process.exitCode = 1;
if (gateResult && !gateResult.passed) process.exitCode = 1;
if (recoveryReport && !recoveryReport.recovered) process.exitCode = 1;
