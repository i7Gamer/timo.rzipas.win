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
  requested: Record<string, ProfileValue | null>;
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

/** The one control question the reviewed fallback cannot answer. */
export const DIRECT_CONTROL = {
  question: 'Which project used Flask?',
  fact: 'spotify-python',
  source: 'spotify-code',
} as const;

/**
 * The data-mode of a built page whose Ask panel is backed by the model (the
 * site builds as off, index or local), and of a build without the panel.
 */
export const FRONTEND_MODEL_MODE = 'local';
export const FRONTEND_OFF_MODE = 'off';

/** The status of a real answer; a fallback or abstention is anything else. */
const ANSWER_STATUS = 'answer';

/**
 * What the direct route proved. Every field is what the evaluator observed
 * itself: the explicitly configured direct stack, the control answer and the
 * built pages' frontend mode. Absent or null never passes.
 */
export interface DirectProof {
  stack: {
    /** The explicitly configured direct gateway; null = none was configured. */
    gatewayUrl: string | null;
    /** The gateway the fault-injection proxy served and that is now closed. */
    closedProxyUrl: string | null;
    /** The origin and Host the control request actually used. */
    origin: string;
    host: string;
    /** The intended public origin and Host (the candidate's configured one). */
    publicOrigin: string | null;
    publicHost: string | null;
  };
  control: {
    /** The control answer's status; null = no readable answer. */
    status: string | null;
    fact: string | null;
    source: string | null;
    modelCalls: number | null;
  };
  /** The data-mode the built page of each locale reports; 'off' = no Ask panel. */
  frontend: { en: string | null; de: string | null };
  /** The model process that answered; null = not observed. */
  instance: { pid: number; startTime: string } | null;
  collector: Collector;
}

/** A direct request to the model host, made with no fault-injection proxy. */
export interface DirectRouteEvidence {
  /** The host the direct request reached. */
  host: string | null;
  /** Model calls the gateway reported for that request. */
  modelCalls: number | null;
  /** The direct stack's proof; without it the receipt is staging only. */
  proof?: DirectProof | null;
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
  /** The versioned evidence record this phase observed (see PhaseRecord). */
  record?: PhaseRecord;
  /** The reviewed profile digests this phase was started from; null = none. */
  reviewed?: ReviewedDigests | null;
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

/** The same process: pid and start time both match; unknown never matches. */
export const sameInstance = (
  a: { pid: number; startTime: string } | null | undefined,
  b: { pid: number; startTime: string } | null | undefined,
) => Boolean(a && b && a.pid === b.pid && a.startTime === b.startTime);

const sameUrl = (left: string | null, right: string | null) => {
  if (!left || !right) return false;
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return left === right;
  }
};

function proofBlockers(
  proof: DirectProof,
  expectedInstance: { pid: number; startTime: string } | null | undefined,
) {
  const { stack, control, frontend } = proof;
  const found: string[] = [];
  if (!stack.gatewayUrl)
    found.push('no direct gateway was configured for the direct route');
  else if (sameUrl(stack.gatewayUrl, stack.closedProxyUrl))
    found.push(
      `the direct gateway ${stack.gatewayUrl} is the closed proxy, not a direct stack`,
    );
  if (!stack.publicOrigin || !stack.publicHost)
    found.push('the intended public origin was not recorded');
  else {
    if (stack.origin !== stack.publicOrigin)
      found.push(
        `the request origin ${stack.origin} is not the public origin ${stack.publicOrigin}`,
      );
    if (stack.host !== stack.publicHost)
      found.push(
        `the request Host ${stack.host} is not the public Host ${stack.publicHost}`,
      );
  }
  for (const locale of LOCALES) {
    const mode = frontend[locale];
    if (mode === null)
      found.push(`the ${locale} frontend was not observed on the built page`);
    else if (mode !== FRONTEND_MODEL_MODE)
      found.push(
        `the ${locale} frontend mode is ${mode}, not ${FRONTEND_MODEL_MODE}`,
      );
  }
  if (control.status !== ANSWER_STATUS)
    found.push(
      `the control question got a fallback or unknown answer (${control.status ?? 'none'})`,
    );
  else {
    if (control.fact !== DIRECT_CONTROL.fact)
      found.push(
        `the control answer used fact ${control.fact ?? 'none'}, not ${DIRECT_CONTROL.fact}`,
      );
    if (control.source !== DIRECT_CONTROL.source)
      found.push(
        `the control answer cited source ${control.source ?? 'none'}, not ${DIRECT_CONTROL.source}`,
      );
  }
  if (!(control.modelCalls && control.modelCalls > 0))
    found.push('the control question did not use the model');
  // undefined: the runtime has no process identity (only llama-server does).
  if (expectedInstance === undefined) {
    /* nothing to compare */
  } else if (!proof.instance)
    found.push('the model process listener was not observed');
  else if (!sameInstance(proof.instance, expectedInstance))
    found.push(
      `the model process was replaced (pid ${proof.instance.pid}, expected ${expectedInstance?.pid ?? 'none'})`,
    );
  if (proof.collector !== 'live')
    found.push('the direct proof did not come from the live collector');
  return found;
}

/**
 * Without a direct stack that answered the control question, the receipt is
 * staging only. The proof must come from an explicitly configured direct
 * gateway with the intended public origin and Host.
 */
export function directRouteBlockers(
  direct: DirectRouteEvidence | null | undefined,
  host: string | null,
  expectedInstance?: { pid: number; startTime: string } | null,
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
  if (!direct.proof)
    return [
      STAGING_ONLY +
        'no explicitly configured direct stack answered the control question',
    ];
  return proofBlockers(direct.proof, expectedInstance).map(
    (text) => STAGING_ONLY + text,
  );
}

export const collectorBlockers = (collector: Collector | undefined) =>
  collector === 'live'
    ? []
    : collector === 'fixture'
      ? ['the observations came from a fixture or test adapter']
      : ['the observation collector was not recorded'];

export function templateBlockers(input: ReceiptInput) {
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
const siteBlockers = (site: ReceiptInput['observedSite']) => [
  ...LOCALES.filter((locale) => !site?.[locale]).map(
    (locale) => `the ${locale} site mode was not observed`,
  ),
  ...LOCALES.filter((locale) => site?.[locale] === FRONTEND_OFF_MODE).map(
    (locale) => `the ${locale} site has no Ask panel (mode off)`,
  ),
];

interface AnsweredRow {
  locale: string;
  resultMode: string | null;
  httpStatus: number | null;
  modelCalls: number | null;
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

/** The shape of the per-phase evidence record; bump on any field change. */
export const PHASE_RECORD_VERSION = 1;
const MODEL_MODE = 'model';
const RECORD_LOCALES = [
  ['en', 'EN'],
  ['de', 'DE'],
] as const;

export type RecordPhase = PhaseName | 'direct';

/** The reviewed profile's identity: what every phase is compared against. */
export interface ReviewedDigests {
  name: string;
  ggufSha256: string;
  templateSha256: string;
  profileSha256: string;
}

/**
 * One versioned record per phase (gate, recovery, direct). Every field is what
 * the phase itself observed; null is "not observed" and never passes. The
 * requested GPU layers are kept apart and never count as offload.
 */
export interface PhaseRecord {
  version: typeof PHASE_RECORD_VERSION;
  phase: RecordPhase;
  /** Only `live` is evidence. */
  collector: Collector | undefined;
  /** The candidate commit asked for and the revisions the images embed. */
  commit: {
    requested: string | null;
    site: string | null;
    gateway: string | null;
  };
  images: { site: string | null; gateway: string | null };
  /** The Ask mode the site reported per locale. */
  frontend: { en: string | null; de: string | null };
  /** The configured browser origin the requests presented. */
  browser: string | null;
  /** The process that owns the model endpoint's listener. */
  listener: { pid: number; startTime: string } | null;
  launcher: {
    observed: boolean;
    /** llama-server build string. */
    build: string | null;
    backend: Backend | null;
  };
  offload: {
    observedLayers: number | null;
    requestedLayers: number | null;
  };
  /** The digests the running process reports; compared with the reviewed. */
  profile: {
    name: string | null;
    ggufSha256: string | null;
    templateSha256: string | null;
    profileSha256: string | null;
  };
  /** What this phase's measurements cover. */
  scope: { suite: string; total: number; manifestDigest: string } | null;
}

export interface PhaseRecordSource {
  phase: RecordPhase;
  collector: Collector | undefined;
  requestedSha: string | null;
  running: ReceiptInput['running'];
  observedSite: ReceiptInput['observedSite'];
  browser: string | null;
  instance:
    | (ProcessIdentity & {
        ggufSha256?: string;
        templateSha256?: string;
        profileSha256?: string;
        backend?: Backend;
        gpuLayers?: number;
      })
    | undefined;
  launcher: { observed: boolean; build: string | null };
  profileName: string | null;
  requestedLayers: number | null;
  suite: { name: string; total: number; manifestDigest: string } | null;
}

type ProcessIdentity = { pid: number; startTime: string };

/** Fold what a phase saw into its versioned record; absent stays null. */
export function buildPhaseRecord(source: PhaseRecordSource): PhaseRecord {
  const { instance, running } = source;
  return {
    version: PHASE_RECORD_VERSION,
    phase: source.phase,
    collector: source.collector,
    commit: {
      requested: source.requestedSha,
      site: running.site?.revision ?? null,
      gateway: running.gateway?.revision ?? null,
    },
    images: {
      site: running.site?.imageId ?? null,
      gateway: running.gateway?.imageId ?? null,
    },
    frontend: {
      en: source.observedSite?.en ?? null,
      de: source.observedSite?.de ?? null,
    },
    browser: source.browser,
    listener: instance
      ? { pid: instance.pid, startTime: instance.startTime }
      : null,
    launcher: {
      observed: source.launcher.observed,
      build: source.launcher.build,
      backend: instance?.backend ?? null,
    },
    offload: {
      observedLayers: instance?.gpuLayers ?? null,
      requestedLayers: source.requestedLayers,
    },
    profile: {
      name: source.profileName,
      ggufSha256: instance?.ggufSha256 ?? null,
      templateSha256: instance?.templateSha256 ?? null,
      profileSha256: instance?.profileSha256 ?? null,
    },
    scope: source.suite
      ? {
          suite: source.suite.name,
          total: source.suite.total,
          manifestDigest: source.suite.manifestDigest,
        }
      : null,
  };
}

function recordImageBlockers(
  label: string,
  name: 'site' | 'gateway',
  record: PhaseRecord,
) {
  const revision = record.commit[name];
  const { requested } = record.commit;
  return [
    ...(record.images[name]
      ? []
      : [`the ${label} ${name} image was not identified`]),
    ...(!revision
      ? [`the ${label} ${name} image embeds no revision`]
      : requested && revision !== requested
        ? [
            `the ${label} ${name} image embeds revision ${revision}, not the requested ${requested}`,
          ]
        : []),
  ];
}

/** One phase's record against the reviewed profile; unknown is a blocker. */
export function phaseRecordBlockers(
  record: PhaseRecord,
  reviewed: ReviewedDigests | null,
) {
  const p: string = record.phase;
  const digests: [string, string | null, string | null, string][] = reviewed
    ? [
        [
          'weights',
          record.profile.ggufSha256,
          reviewed.ggufSha256,
          'weights were',
        ],
        [
          'chat template',
          record.profile.templateSha256,
          reviewed.templateSha256,
          'chat template was',
        ],
        [
          'profile digest',
          record.profile.profileSha256,
          reviewed.profileSha256,
          'profile digest was',
        ],
      ]
    : [];
  return [
    ...(record.version === PHASE_RECORD_VERSION
      ? []
      : [
          `the ${p} evidence record has version ${record.version}, not ${PHASE_RECORD_VERSION}`,
        ]),
    ...(record.collector === 'live'
      ? []
      : [`the ${p} evidence did not come from the live collector`]),
    ...(record.commit.requested
      ? []
      : [`the ${p} record has no requested commit`]),
    ...recordImageBlockers(p, 'site', record),
    ...recordImageBlockers(p, 'gateway', record),
    ...RECORD_LOCALES.flatMap(([locale, label]) => {
      const mode = record.frontend[locale];
      return mode === MODEL_MODE
        ? []
        : [
            mode
              ? `the ${p} ${label} frontend mode was ${mode}, not ${MODEL_MODE}`
              : `the ${p} ${label} frontend mode was not observed as ${MODEL_MODE}`,
          ];
    }),
    ...(record.browser ? [] : [`the ${p} browser identity was not configured`]),
    ...(record.listener
      ? []
      : [`the ${p} model listener (pid, start time) was not observed`]),
    ...(record.launcher.observed
      ? []
      : [`the ${p} launcher evidence is missing`]),
    ...(record.launcher.build
      ? []
      : [`the ${p} llama-server build was not observed`]),
    ...(record.launcher.backend
      ? record.launcher.backend === 'gpu'
        ? record.offload.observedLayers === null
          ? [
              `the ${p} offloaded layers were not observed (${record.offload.requestedLayers ?? 'none'} were only requested)`,
            ]
          : record.offload.observedLayers > 0
            ? []
            : [`the ${p} observed no offloaded layers on a GPU`]
        : []
      : [`the ${p} backend was not observed`]),
    ...(record.scope ? [] : [`the ${p} measurement scope was not recorded`]),
    ...(reviewed
      ? [
          ...(record.profile.name === reviewed.name
            ? []
            : [
                `the ${p} ran profile ${record.profile.name ?? 'none'}, not the reviewed ${reviewed.name}`,
              ]),
          ...digests.flatMap(([what, seen, expected, noun]) =>
            seen === null
              ? [`the ${p} ${noun} not observed`]
              : seen === expected
                ? []
                : [
                    `the ${p} ${what} ${what === 'weights' ? 'differ' : 'differs'} from the reviewed profile ${reviewed.name}`,
                  ],
          ),
        ]
      : [`no reviewed profile to compare the ${p} against`]),
  ];
}

const sameListener = (a: PhaseRecord['listener'], b: PhaseRecord['listener']) =>
  Boolean(a && b && a.pid === b.pid && a.startTime === b.startTime);

/**
 * Every phase record on its own against the reviewed profile, then the
 * identity that must not change between phases (process, images, build).
 */
export function phaseRecordsBlockers(
  records: readonly PhaseRecord[],
  reviewed: ReviewedDigests | null,
) {
  if (records.length === 0) return ['no phase evidence record was collected'];
  const [first, ...rest] = records;
  const between = (other: PhaseRecord) => {
    const pair = `between ${first.phase} and ${other.phase}`;
    return [
      ...(first.listener &&
      other.listener &&
      !sameListener(first.listener, other.listener)
        ? [
            `the model process was replaced ${pair} (pid ${first.listener.pid} became ${other.listener.pid})`,
          ]
        : []),
      ...(first.images.site !== other.images.site
        ? [`site image differs ${pair}`]
        : []),
      ...(first.images.gateway !== other.images.gateway
        ? [`gateway image differs ${pair}`]
        : []),
      ...(first.commit.requested !== other.commit.requested
        ? [`requested commit differs ${pair}`]
        : []),
      ...(first.launcher.build !== other.launcher.build
        ? [`llama-server build differs ${pair}`]
        : []),
    ];
  };
  return [
    ...records.flatMap((record) => phaseRecordBlockers(record, reviewed)),
    ...rest.flatMap(between),
  ];
}

/**
 * The hook for the release join: each phase's record against that phase's own
 * reviewed profile, a later direct record against the gate's, then the
 * identity across all of them. A phase that left no record is a blocker.
 */
export function phaseEvidenceBlockers(
  phases: readonly PhaseEvidence[],
  direct?: { record: PhaseRecord; reviewed?: ReviewedDigests | null } | null,
) {
  const missing = phases
    .filter(({ record }) => !record)
    .map(({ phase }) => `the ${phase} phase left no evidence record`);
  const entries = [
    ...phases.flatMap(({ record, reviewed }) =>
      record ? [{ record, reviewed: reviewed ?? null }] : [],
    ),
    ...(direct
      ? [
          {
            record: direct.record,
            reviewed: direct.reviewed ?? phases[0]?.reviewed ?? null,
          },
        ]
      : []),
  ];
  const own = entries.flatMap(({ record, reviewed }) =>
    phaseRecordBlockers(record, reviewed),
  );
  const crossed = phaseRecordsBlockers(
    entries.map(({ record }) => record),
    null,
  ).filter((text) => !own.includes(text) && text.includes(' between '));
  return [
    ...missing,
    ...(entries.length ? own : ['no phase evidence record was collected']),
    ...crossed,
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
    ...directRouteBlockers(
      input.directRoute,
      target.host,
      target.runtime === 'llama-server'
        ? (input.backend.instance ?? null)
        : undefined,
    ),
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
