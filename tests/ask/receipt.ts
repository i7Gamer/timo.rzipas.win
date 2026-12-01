// Contract 4: the evaluator separates a measured fact from a releasable
// result. The receipt records what was requested, what was independently
// observed to be running and what the run covered; any gap is a blocker, and a
// receipt with a blocker is diagnostics only, never a release pass.
import { createHash } from 'node:crypto';
import { selectorDeadlineBlockers } from './gate.ts';

export const RECEIPT_VERSION = 4;
const SHA256_PATTERN = /[0-9a-f]{64}/;
const MODELFILE_BLOB_PATTERN = /^FROM\s+\S*sha256-([0-9a-f]{64})\s*$/m;
const REVISION_LABEL = 'org.opencontainers.image.revision';

export type Backend = 'cpu' | 'gpu';
export type CheckoutState = 'clean' | 'dirty' | 'unknown';

export interface RunningImage {
  imageId: string;
  /** The revision the image embeds; null when it embeds none. */
  revision: string | null;
}

/** A profile field value; null in `observed` means it was not observable. */
export type ProfileValue = string | number;

/** What the launcher was asked to run and what the live runtime reported. */
export interface ProfileEvidence {
  requested: Record<string, ProfileValue>;
  observed: Record<string, ProfileValue | null>;
}

/** End-to-end call timings; selector time is recorded apart (see gate.ts). */
export interface CallTimingRecord {
  endToEnd: { calls: number; maxMs: number | null; slowestKey: string | null };
  timeouts: { key?: string; ms: number; httpStatus: number | null }[];
  selector: { reported: boolean; note: string };
}

/** What the parent release process did to put Docker back as it found it. */
export interface CleanupRecord {
  adapter: 'production' | 'diagnostic';
  restored: string[];
  failures: string[];
}

/** Where the observations came from: only the live collector is evidence. */
export type Collector = 'live' | 'fixture';

/** A direct request to the model host, made with no fault-injection proxy. */
export interface DirectRouteEvidence {
  /** The host the direct request reached. */
  host: string | null;
  /** Model calls the gateway reported for that request. */
  modelCalls: number | null;
}

export interface ReceiptInput {
  /** Live collector or a fixture/test adapter; anything else is no evidence. */
  collector?: Collector;
  /** The release attempt this evidence belongs to. */
  attemptId?: string;
  /** The candidate commit the operator asked to test. */
  requestedSha: string | null;
  /** The evaluator's own checkout: informational, never the tested build. */
  checkout: { commit: string | null; status: CheckoutState };
  /** Read from the running containers, not from the checkout. */
  running: { site: RunningImage | null; gateway: RunningImage | null };
  target: {
    host: string | null;
    runtime: string;
    /** Requested and observed stay separate: observed is never the config. */
    profile: ProfileEvidence | null;
    /** Process-instance evidence from the launcher; null = not applicable. */
    launcherEvidence: boolean | null;
  };
  /** The chat template's reviewed digest and the one the process reports. */
  template?: {
    expectedSha256: string | null;
    observedSha256: string | null;
  };
  weights: {
    /** The reviewed SHA-256 of the weights file (GGUF). */
    expectedSha256: string | null;
    /** The weight blob the running model reports. */
    observedSha256: string | null;
    /** A manifest digest, which is never the weights' hash. */
    manifestDigest: string | null;
  };
  backend: {
    claimed: Backend;
    observed: Backend | null;
    gpuLayers: number | null;
    /** The model process this phase observed (llama-server only). */
    instance?: { pid: number; startTime: string } | null;
  };
  fixtures: {
    required: readonly string[];
    /** Sent to the gateway (whatever came back). */
    attempted: readonly string[];
    /** Transport only: an HTTP 200 came back. Says nothing about the answer. */
    completed: readonly string[];
    /** The answer met its declared expectation. */
    matched: readonly string[];
  };
  /** The selector deadline the gateway ran with; null = not attested. */
  deadline?: { selectorMs: number | null };
  /** Every call's end-to-end time, maximum and failed calls. */
  calls?: CallTimingRecord;
  /** How the evaluator reached the gateway (not the site's own mode). */
  evaluatorTransport?: string;
  /** The Ask mode the site reported per locale; null = not observed. */
  observedSite?: { en: string | null; de: string | null };
  /** The route classifications the final answers took. */
  routes?: string;
  /** A direct, uninjected request that used the model; null = not proved. */
  directRoute?: DirectRouteEvidence | null;
  timings: {
    warmP95Ms: number | null;
    /** Restart command until the server reported ready (llama-server only). */
    restartToReadyMs?: number | null;
    /** The first request after the model reported ready. */
    coldMs: number | null;
    /** Restart command to the first answer (llama-server only). */
    coldRestartToAnswerMs?: number | null;
  };
  recovery: { recovered: boolean | null };
  /** The model gate's verdict; null when it was not evaluated. */
  gatePassed: boolean | null;
  /** What the required fixtures are, and what they leave out. */
  suite?: SuiteDescription;
  /** Observation limits that do not block but must not be hidden. */
  notes?: string[];
}

export type PhaseName = 'gate' | 'recovery';

/** What one quota-isolated phase observed; the release entry point joins them. */
export type PhaseEvidence = ReceiptInput & { phase: PhaseName };

export type Receipt = ReceiptInput & {
  version: typeof RECEIPT_VERSION;
  cleanup?: CleanupRecord;
  blockers: string[];
  releasable: boolean;
  /** True when the direct route is unproved: a staging result, not production. */
  stagingOnly: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object';

/** What identifies a fixture: its id, input and expectation, history too. */
export interface FixtureIdentity {
  suite: string;
  question: string;
  id?: string;
  locale?: string;
  status?: string;
  acceptableIds?: readonly (readonly string[])[];
  expectedMode?: string;
  requiresModelCall?: boolean;
  history?: readonly { question: string; answerIds: readonly string[] }[];
}

const FINGERPRINT_LENGTH = 12;
const normalizeText = (text: string) => text.trim().replace(/\s+/g, ' ');

/** A hash of the normalized input and expectation, history included. */
export function fixtureFingerprint(fixture: FixtureIdentity) {
  const alternatives = (fixture.acceptableIds ?? [])
    .map((ids) => [...ids].sort())
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const normalized = {
    question: normalizeText(fixture.question),
    locale: fixture.locale ?? null,
    status: fixture.status ?? null,
    acceptableIds: alternatives,
    expectedMode: fixture.expectedMode ?? null,
    requiresModelCall: fixture.requiresModelCall ?? null,
    history: (fixture.history ?? []).map((turn) => ({
      question: normalizeText(turn.question),
      answerIds: turn.answerIds,
    })),
  };
  return createHash('sha256')
    .update(JSON.stringify(normalized))
    .digest('hex')
    .slice(0, FINGERPRINT_LENGTH);
}

/**
 * The key a fixture is required, attempted, completed and matched under:
 * suite, stable id (or the normalized question) and the fingerprint.
 */
export const fixtureKey = (fixture: FixtureIdentity) =>
  `${fixture.suite}:${fixture.id ?? normalizeText(fixture.question)}#${fixtureFingerprint(fixture)}`;

export const RELEASE_SUITE_NAME = 'packaged release gate';

export interface SuiteDescription {
  name: string;
  total: number;
  cases: Record<string, number>;
  /** Order-independent digest of the exact required keys. */
  manifestDigest: string;
  covers: string[];
  notCovered: string[];
}

/** The size of the final question set a release can credit. */
export const FINAL_SET_SIZE = 240;
const FINAL_SET_LINE = 'the 240-question final set';
const MANDATORY_SUITES = ['packaged-warm', 'packaged-abstention', 'sentinel'];

/** The same digest for the same keys in any order. */
export const manifestDigest = (keys: readonly string[]) =>
  createHash('sha256')
    .update(JSON.stringify([...keys].sort()))
    .digest('hex');

const SUITE_COVERS = [
  'reviewed packaged answers in both languages (English and German)',
  'model answers and abstention through the selector (sentinels)',
  'warm latency and the cold first request',
  'the gateway outage and its recovery',
];
const BROADER_SUITES = ['original', 'paraphrases', 'routing', 'held-out'];
const OTHER_NOT_COVERED = [
  FINAL_SET_LINE,
  'browser and UI behaviour',
  'sustained concurrent load',
];

/** Names the required cases, and what a pass here says nothing about. */
export function describeSuite(
  required: readonly string[],
  finalSetKeys: readonly string[] = [],
): SuiteDescription {
  const have = new Set(required);
  const finalCovered =
    finalSetKeys.length === FINAL_SET_SIZE &&
    finalSetKeys.every((key) => have.has(key));
  const cases: Record<string, number> = {};
  for (const key of required) {
    const suite = key.slice(0, key.indexOf(':'));
    cases[suite] = (cases[suite] ?? 0) + 1;
  }
  return {
    name: RELEASE_SUITE_NAME,
    total: required.length,
    cases,
    manifestDigest: manifestDigest(required),
    covers: [
      ...SUITE_COVERS,
      ...Object.entries(cases)
        .filter(([suite]) => !MANDATORY_SUITES.includes(suite))
        .map(([suite, count]) => `${suite} (${count} questions)`),
    ],
    notCovered: [
      ...BROADER_SUITES.filter((suite) => !(suite in cases)).map(
        (suite) => `the ${suite} question suite`,
      ),
      ...OTHER_NOT_COVERED.filter(
        (line) => line !== FINAL_SET_LINE || !finalCovered,
      ),
    ],
  };
}

/** The mandatory set followed by extras not already in it: extras only append. */
export function withExtras<T extends FixtureIdentity>(
  required: readonly T[],
  extras: readonly T[],
) {
  const seen = new Set(required.map(fixtureKey));
  return [
    ...required,
    ...extras.filter((fixture) => {
      const key = fixtureKey(fixture);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  ];
}

/** `git status --porcelain`: a failed reading is unknown, never clean. */
export function checkoutStatus(reading: {
  ok: boolean;
  stdout: string;
}): CheckoutState {
  if (!reading.ok) return 'unknown';
  return reading.stdout.trim() ? 'dirty' : 'clean';
}

/**
 * The image a running container was created from, with the revision baked
 * into that image. `container` is `docker inspect <container>`, `image` is
 * `docker image inspect <that image id>`. Labels on the container are ignored
 * (a shell variable can set any value): only the image's own label counts, and
 * only when the inspected image is the one the container runs.
 */
export function runningImage(
  container: unknown,
  image: unknown,
): RunningImage | null {
  const running = Array.isArray(container) ? container[0] : null;
  if (!isRecord(running) || typeof running.Image !== 'string') return null;
  const built = Array.isArray(image) ? image[0] : null;
  const labels =
    isRecord(built) &&
    built.Id === running.Image &&
    isRecord(built.Config) &&
    isRecord(built.Config.Labels)
      ? built.Config.Labels
      : {};
  const revision = labels[REVISION_LABEL];
  return {
    imageId: running.Image,
    revision: typeof revision === 'string' && revision ? revision : null,
  };
}

/** The weight blob (not the manifest digest) of an /api/show body. */
export function ollamaWeightBlob(show: unknown) {
  if (!isRecord(show) || typeof show.modelfile !== 'string') return null;
  return MODELFILE_BLOB_PATTERN.exec(show.modelfile)?.[1] ?? null;
}

/** CPU or GPU from the resident model in /api/ps; null when not observable. */
export function ollamaBackend(ps: unknown, model: string): Backend | null {
  if (!isRecord(ps) || !Array.isArray(ps.models)) return null;
  const entry = (ps.models as unknown[]).find(
    (candidate) => isRecord(candidate) && candidate.name === model,
  );
  if (!isRecord(entry) || typeof entry.size_vram !== 'number') return null;
  return entry.size_vram > 0 ? 'gpu' : 'cpu';
}

/** The context length of the resident model in /api/ps; null if not shown. */
export function ollamaContext(ps: unknown, model: string): number | null {
  if (!isRecord(ps) || !Array.isArray(ps.models)) return null;
  const entry = (ps.models as unknown[]).find(
    (candidate) => isRecord(candidate) && candidate.name === model,
  );
  return isRecord(entry) &&
    typeof entry.context_length === 'number' &&
    Number.isFinite(entry.context_length)
    ? entry.context_length
    : null;
}

/** Whether `text` is a SHA-256 hex digest. */
export const isSha256 = (text: string) =>
  text.length === 64 && SHA256_PATTERN.test(text);

export function imageBlockers(
  name: string,
  image: RunningImage | null,
  requested: string | null,
) {
  if (!image) return [`the running ${name} image was not identified`];
  if (!image.revision)
    return [
      `the running ${name} image ${image.imageId} has no embedded revision`,
    ];
  if (requested && image.revision !== requested)
    return [
      `the running ${name} image ${image.imageId} embeds revision ${image.revision}, not the requested ${requested}`,
    ];
  return [];
}

/** Every requested field must be observed, and observed must equal it. */
export function profileBlockers(profile: ProfileEvidence | null) {
  if (!profile) return ['the effective profile was not observed'];
  const unseen: string[] = [];
  const wrong: string[] = [];
  for (const [field, requested] of Object.entries(profile.requested)) {
    const observed = profile.observed[field];
    if (observed === null || observed === undefined) unseen.push(field);
    else if (observed !== requested)
      wrong.push(`${field} observed ${observed}, requested ${requested}`);
  }
  return [
    ...unseen.map(
      (field) => `the effective profile field ${field} was not observed`,
    ),
    ...(wrong.length
      ? [`the effective profile differs: ${wrong.join('; ')}`]
      : []),
  ];
}

function weightBlockers({
  expectedSha256,
  observedSha256,
  manifestDigest,
}: ReceiptInput['weights']) {
  if (observedSha256 && manifestDigest && observedSha256 === manifestDigest)
    return ['the manifest digest is not the weight blob digest'];
  if (!expectedSha256 || !observedSha256)
    return [
      `the weights were not verified (reviewed ${expectedSha256 ?? 'none'}, observed ${observedSha256 ?? 'none'})`,
    ];
  if (expectedSha256 !== observedSha256)
    return ['the observed weights differ from the reviewed digest'];
  return [];
}

export function backendBlockers({
  claimed,
  observed,
  gpuLayers,
}: ReceiptInput['backend']) {
  if (!observed) return ['the backend was not observed'];
  if (claimed !== observed)
    return [`claimed ${claimed} but observed ${observed}`];
  if (claimed === 'gpu' && !(gpuLayers && gpuLayers > 0))
    return [
      `a GPU is claimed but its offloaded layers were not observed (${gpuLayers})`,
    ];
  return [];
}

function fixtureBlockers({
  required,
  attempted,
  completed,
  matched,
}: ReceiptInput['fixtures']) {
  if (required.length === 0) return ['no required fixtures were defined'];
  const ran = new Set(attempted);
  const done = new Set(completed);
  const right = new Set(matched);
  const total = required.length;
  const missing = required.filter((key) => !ran.has(key));
  const failed = required.filter((key) => ran.has(key) && !done.has(key));
  const wrong = required.filter((key) => done.has(key) && !right.has(key));
  return [
    ...(missing.length
      ? [`${missing.length} of ${total} required fixtures did not run`]
      : []),
    ...(failed.length
      ? [
          `${failed.length} of ${total} required fixtures did not complete over HTTP`,
        ]
      : []),
    ...(wrong.length
      ? [`${wrong.length} of ${total} required fixtures got a wrong answer`]
      : []),
  ];
}

const STAGING_ONLY = 'staging only: ';

/** Without a direct request that used the model, the receipt is staging only. */
export function directRouteBlockers(
  direct: DirectRouteEvidence | null | undefined,
  host: string | null,
) {
  if (!direct)
    return [
      STAGING_ONLY + 'no direct request without the fault-injection proxy',
    ];
  if (!direct.host || direct.host !== host)
    return [
      STAGING_ONLY +
        `the direct route reached host ${direct.host ?? 'none'}, not the target ${host ?? 'none'}`,
    ];
  if (!(direct.modelCalls && direct.modelCalls > 0))
    return [STAGING_ONLY + 'the direct request did not use the model'];
  return [];
}

const collectorBlockers = (collector: Collector | undefined) =>
  collector === 'live'
    ? []
    : collector === 'fixture'
      ? ['the observations came from a fixture or test adapter']
      : ['the observation collector was not recorded'];

function templateBlockers(input: ReceiptInput) {
  if (input.target.runtime !== 'llama-server') return [];
  const { expectedSha256, observedSha256 } = input.template ?? {
    expectedSha256: null,
    observedSha256: null,
  };
  if (!expectedSha256 || !observedSha256)
    return [
      `the chat template was not verified (reviewed ${expectedSha256 ?? 'none'}, observed ${observedSha256 ?? 'none'})`,
    ];
  return expectedSha256 === observedSha256
    ? []
    : ['the observed chat template differs from the reviewed digest'];
}

const LOCALES = ['en', 'de'] as const;
const siteBlockers = (site: ReceiptInput['observedSite']) =>
  LOCALES.filter((locale) => !site?.[locale]).map(
    (locale) => `the ${locale} site mode was not observed`,
  );

interface AnsweredRow {
  locale: string;
  resultMode: string | null;
  httpStatus: number | null;
  modelCalls: number | null;
}

/** The site mode(s) seen in each locale's answered rows; null = none seen. */
export function observedSiteModes(rows: readonly AnsweredRow[]) {
  const modes = (locale: string) => {
    const seen = new Set(
      rows
        .filter((row) => row.locale === locale && row.httpStatus === 200)
        .flatMap((row) => (row.resultMode ? [row.resultMode] : [])),
    );
    return seen.size ? [...seen].sort().join(',') : null;
  };
  return { en: modes('en'), de: modes('de') };
}

/**
 * A direct request that used the model, proved only when no fault-injection
 * proxy stood between the gateway and the model host; null = not proved.
 */
export function directRouteEvidence({
  proxied,
  host,
  rows,
}: {
  proxied: boolean;
  host: string | null;
  rows: readonly AnsweredRow[];
}): DirectRouteEvidence | null {
  if (proxied) return null;
  return {
    host,
    modelCalls: rows
      .filter((row) => row.httpStatus === 200)
      .reduce((total, row) => total + (row.modelCalls ?? 0), 0),
  };
}

/** The one deadline both phases must have attested; any drift fails. */
export function phaseDriftBlockers(
  gate: Pick<ReceiptInput, 'deadline'>,
  recovery: Pick<ReceiptInput, 'deadline'>,
) {
  const first = gate.deadline?.selectorMs ?? null;
  const second = recovery.deadline?.selectorMs ?? null;
  if (first === null || second === null)
    return ['a phase did not attest the selector deadline'];
  return first === second
    ? []
    : [
        `the phases ran with different selector deadlines (${first} ms and ${second} ms)`,
      ];
}

/** Everything that keeps this run from being a release pass. */
export function receiptBlockers(
  input: ReceiptInput & { cleanup?: CleanupRecord },
) {
  const { requestedSha, checkout, target, timings, recovery } = input;
  return [
    ...(requestedSha ? [] : ['no candidate SHA was requested']),
    ...(requestedSha && checkout.commit && checkout.commit !== requestedSha
      ? [
          `the checkout is at ${checkout.commit}, not the requested ${requestedSha}`,
        ]
      : []),
    ...(checkout.status === 'unknown'
      ? ['the checkout status is unknown']
      : checkout.status === 'dirty'
        ? ['the checkout has uncommitted changes']
        : []),
    ...imageBlockers('site', input.running.site, requestedSha),
    ...imageBlockers('gateway', input.running.gateway, requestedSha),
    ...(target.host ? [] : ['the target host was not identified']),
    ...profileBlockers(target.profile),
    ...(target.launcherEvidence === false
      ? ['the launcher evidence (process instance) is missing']
      : []),
    ...collectorBlockers(input.collector),
    ...weightBlockers(input.weights),
    ...templateBlockers(input),
    ...siteBlockers(input.observedSite),
    ...directRouteBlockers(input.directRoute, target.host),
    ...(input.cleanup?.adapter === 'diagnostic'
      ? ['a diagnostic Docker adapter cannot qualify as production evidence']
      : []),
    ...backendBlockers(input.backend),
    ...fixtureBlockers(input.fixtures),
    ...selectorDeadlineBlockers(input.deadline?.selectorMs ?? null),
    ...(timings.warmP95Ms === null || timings.coldMs === null
      ? ['the warm or cold timings are missing']
      : []),
    ...(recovery.recovered === true
      ? []
      : ['the recovery evidence is missing or failed']),
    ...(input.gatePassed === true ? [] : ['the model gate did not pass']),
  ];
}

/** The versioned receipt: `releasable` only when nothing blocks it. */
export function buildReceipt(
  input: ReceiptInput & { cleanup?: CleanupRecord },
): Receipt {
  const blockers = receiptBlockers(input);
  return {
    version: RECEIPT_VERSION,
    ...input,
    blockers,
    releasable: blockers.length === 0,
    stagingOnly: blockers.some((blocker) => blocker.startsWith(STAGING_ONLY)),
  };
}
