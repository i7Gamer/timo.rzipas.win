// Contract 4: the evaluator separates a measured fact from a releasable
// result. The receipt records what was requested, what was independently
// observed to be running and what the run covered; any gap is a blocker, and a
// receipt with a blocker is diagnostics only, never a release pass.

export const RECEIPT_VERSION = 1;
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

export interface ReceiptInput {
  /** The candidate commit the operator asked to test. */
  requestedSha: string | null;
  /** The evaluator's own checkout: informational, never the tested build. */
  checkout: { commit: string | null; status: CheckoutState };
  /** Read from the running containers, not from the checkout. */
  running: { site: RunningImage | null; gateway: RunningImage | null };
  target: {
    host: string | null;
    runtime: string;
    profile: Record<string, unknown> | null;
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
  };
  fixtures: {
    required: readonly string[];
    attempted: readonly string[];
    completed: readonly string[];
  };
  timings: { warmP95Ms: number | null; coldMs: number | null };
  recovery: { recovered: boolean | null };
  /** The model gate's verdict; null when it was not evaluated. */
  gatePassed: boolean | null;
}

export type Receipt = ReceiptInput & {
  version: typeof RECEIPT_VERSION;
  blockers: string[];
  releasable: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object';

/** The key a fixture is required and completed under. */
export const fixtureKey = ({
  suite,
  question,
}: {
  suite: string;
  question: string;
}) => `${suite}:${question}`;

/** The mandatory set followed by extras not already in it: extras only append. */
export function withExtras<T extends { suite: string; question: string }>(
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

/** Image id and embedded revision from `docker inspect <container>` output. */
export function runningImage(inspect: unknown): RunningImage | null {
  const container = Array.isArray(inspect) ? inspect[0] : null;
  if (!isRecord(container) || typeof container.Image !== 'string') return null;
  const labels =
    isRecord(container.Config) && isRecord(container.Config.Labels)
      ? container.Config.Labels
      : {};
  const revision = labels[REVISION_LABEL];
  return {
    imageId: container.Image,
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

/** Whether `text` is a SHA-256 hex digest. */
export const isSha256 = (text: string) =>
  text.length === 64 && SHA256_PATTERN.test(text);

function imageBlockers(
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

function backendBlockers({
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
}: ReceiptInput['fixtures']) {
  const ran = new Set(attempted);
  const missing = required.filter((key) => !ran.has(key));
  const done = new Set(completed);
  return [
    ...(missing.length
      ? [
          `${missing.length} of ${required.length} required fixtures did not run`,
        ]
      : []),
    ...(required.some((key) => done.has(key)) ? [] : ['no fixture completed']),
  ];
}

/** Everything that keeps this run from being a release pass. */
export function receiptBlockers(input: ReceiptInput) {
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
    ...(target.profile ? [] : ['the effective profile was not observed']),
    ...weightBlockers(input.weights),
    ...backendBlockers(input.backend),
    ...fixtureBlockers(input.fixtures),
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
export function buildReceipt(input: ReceiptInput): Receipt {
  const blockers = receiptBlockers(input);
  return {
    version: RECEIPT_VERSION,
    ...input,
    blockers,
    releasable: blockers.length === 0,
  };
}
