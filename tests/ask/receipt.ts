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

/** A profile field value; null in `observed` means it was not observable. */
export type ProfileValue = string | number;

/** What the launcher was asked to run and what the live runtime reported. */
export interface ProfileEvidence {
  requested: Record<string, ProfileValue>;
  observed: Record<string, ProfileValue | null>;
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
    /** Requested and observed stay separate: observed is never the config. */
    profile: ProfileEvidence | null;
    /** Process-instance evidence from the launcher; null = not applicable. */
    launcherEvidence: boolean | null;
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

export type PhaseName = 'gate' | 'recovery';

/** What one quota-isolated phase observed; the release entry point joins them. */
export type PhaseEvidence = ReceiptInput & { phase: PhaseName };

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

/** Every requested field must be observed, and observed must equal it. */
function profileBlockers(profile: ProfileEvidence | null) {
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
    ...profileBlockers(target.profile),
    ...(target.launcherEvidence === false
      ? ['the launcher evidence (process instance) is missing']
      : []),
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
