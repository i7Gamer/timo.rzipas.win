// The release entry point's logic: the gate and the recovery run as two
// separate, quota-isolated phases; their evidence is joined into one receipt
// only when both describe the same candidate, images, weights, profile, host
// and fixture manifest. Anything else is a blocker.
import { dirname, join } from 'node:path';
import { latencyReport, type LatencyReport } from './latency.ts';
import { RESERVED_ROUTE_FLAGS } from './release-route.ts';
import { assertReleaseSuite } from './suite-selection.ts';
import {
  backendBlockers,
  buildReceipt,
  collectorBlockers,
  imageBlockers,
  phaseDriftBlockers,
  profileBlockers,
  sameInstance,
  templateBlockers,
  type CleanupRecord,
  type DirectRouteEvidence,
  type PhaseEvidence,
  type PhaseName,
  type Receipt,
  type ReceiptInput,
  type RunningImage,
} from './receipt.ts';

export const PHASES: readonly PhaseName[] = ['gate', 'recovery'];
export const CANDIDATE_FLAG = '--candidate-sha';
export const ATTEMPT_FLAG = '--attempt-id';
/** Flags the release command owns; callers must not choose them. */
export const RESERVED_PHASE_FLAGS = [
  '--gate',
  '--recovery',
  '--report',
  ATTEMPT_FLAG,
  ...RESERVED_ROUTE_FLAGS,
];

export { newAttemptId } from './release-publish.ts';

/** Every report an attempt writes, under its own name: nothing is shared. */
export function attemptPaths(receiptPath: string, attemptId: string) {
  const dir = dirname(receiptPath);
  return {
    gate: join(dir, `release-${attemptId}-gate.json`),
    recovery: join(dir, `release-${attemptId}-recovery.json`),
    receipt: receiptPath,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const EMPTY_INPUT: ReceiptInput = {
  requestedSha: null,
  checkout: { commit: null, status: 'unknown' },
  running: { site: null, gateway: null },
  target: { host: null, runtime: '', profile: null, launcherEvidence: null },
  weights: { expectedSha256: null, observedSha256: null, manifestDigest: null },
  backend: { claimed: 'cpu', observed: null, gpuLayers: null },
  fixtures: { required: [], attempted: [], completed: [], matched: [] },
  timings: { warmP95Ms: null, coldMs: null },
  recovery: { recovered: null },
  gatePassed: null,
};

/** The phase evidence a phase report carries, or null if it is malformed. */
export function parsePhaseEvidence(
  report: unknown,
  phase: PhaseName,
): PhaseEvidence | null {
  const evidence = isRecord(report) ? report.phaseEvidence : null;
  if (!isRecord(evidence) || evidence.phase !== phase) return null;
  const { fixtures } = evidence;
  const fixturesOk =
    isRecord(fixtures) &&
    ['required', 'attempted', 'completed', 'matched'].every((key) =>
      Array.isArray(fixtures[key]),
    );
  const sectionsOk = [
    'checkout',
    'running',
    'target',
    'weights',
    'backend',
    'timings',
    'recovery',
  ].every((key) => isRecord(evidence[key]));
  return fixturesOk && sectionsOk
    ? (evidence as unknown as PhaseEvidence)
    : null;
}

/**
 * The evaluator arguments of one phase: the shared ones plus its own. `extra`
 * are the phase-only arguments the release adds (the route's); they are never
 * taken from the caller's command line.
 */
export function phaseArgs(
  common: readonly string[],
  phase: PhaseName,
  reportPath: string,
  extra: readonly string[] = [],
) {
  assertReleaseSuite([...common, `--${phase}`]);
  const reserved = RESERVED_PHASE_FLAGS.find((flag) => common.includes(flag));
  if (reserved)
    throw new Error(
      `the release command chooses the phases and report paths itself; remove ${reserved}`,
    );
  if (!common.includes(CANDIDATE_FLAG))
    throw new Error(`${CANDIDATE_FLAG} <sha> is required for a release`);
  return [...common, `--${phase}`, '--report', reportPath, ...extra];
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key) => b.includes(key));

const sameRecord = (a: object, b: object) =>
  JSON.stringify(Object.entries(a).sort()) ===
  JSON.stringify(Object.entries(b).sort());

const sameImage = (a: RunningImage | null, b: RunningImage | null) =>
  a?.imageId === b?.imageId && a?.revision === b?.revision;

/** What differs between the phases; each phase must describe one run. */
function identityBlockers(gate: PhaseEvidence, recovery: PhaseEvidence) {
  const seen = (x: string | null, y: string | null) =>
    Boolean(x && y && x !== y);
  const profiles = [gate.target.profile, recovery.target.profile] as const;
  const [a, b] = profiles;
  const checks: [string, boolean][] = [
    ['candidate differs', gate.requestedSha !== recovery.requestedSha],
    [
      'site image differs',
      !sameImage(gate.running.site, recovery.running.site),
    ],
    [
      'gateway image differs',
      !sameImage(gate.running.gateway, recovery.running.gateway),
    ],
    ['target host differs', gate.target.host !== recovery.target.host],
    ['runtime differs', gate.target.runtime !== recovery.target.runtime],
    [
      'requested profile differs',
      Boolean(a && b && !sameRecord(a.requested, b.requested)),
    ],
    [
      'observed profile differs',
      Boolean(a && b && !sameRecord(a.observed, b.observed)),
    ],
    [
      'weights differ',
      seen(gate.weights.expectedSha256, recovery.weights.expectedSha256) ||
        seen(gate.weights.observedSha256, recovery.weights.observedSha256),
    ],
    [
      'claimed backend differs',
      gate.backend.claimed !== recovery.backend.claimed,
    ],
    [
      'observed backend differs',
      seen(gate.backend.observed, recovery.backend.observed),
    ],
    [
      'model process differs',
      Boolean(
        gate.backend.instance &&
        recovery.backend.instance &&
        !sameInstance(gate.backend.instance, recovery.backend.instance),
      ),
    ],
    [
      'fixture manifest differs',
      !sameSet(gate.fixtures.required, recovery.fixtures.required),
    ],
  ];
  return checks
    .filter(([, different]) => different)
    .map(([name]) => `${name} between phases`);
}

/**
 * Only stable properties (backend, offloaded layers, weights) are carried from
 * the gate, and only across a model process proven to be the same one.
 */
function carriedFromGate(gate: PhaseEvidence, recovery: PhaseEvidence) {
  const same = sameInstance(gate.backend.instance, recovery.backend.instance);
  return {
    same,
    backend: {
      ...recovery.backend,
      observed:
        recovery.backend.observed ?? (same ? gate.backend.observed : null),
      gpuLayers:
        recovery.backend.gpuLayers ?? (same ? gate.backend.gpuLayers : null),
    },
    weightsObserved:
      recovery.weights.observedSha256 ??
      (same ? gate.weights.observedSha256 : null),
  };
}

const RECOVERY_PREFIX = 'recovery phase: ';

/**
 * The recovery phase checked on its own, not through the gate: its checkout,
 * images, profile, weights and backend. What it did not observe is carried
 * from the gate only across the same proven model process; otherwise it is a
 * blocker.
 */
function recoveryBlockers(gate: PhaseEvidence, recovery: PhaseEvidence) {
  const { requestedSha, checkout } = recovery;
  const carried = carriedFromGate(gate, recovery);
  const found = [
    ...(checkout.commit && requestedSha && checkout.commit !== requestedSha
      ? [
          `the checkout is at ${checkout.commit}, not the requested ${requestedSha}`,
        ]
      : []),
    ...(checkout.status === 'dirty'
      ? ['the checkout has uncommitted changes']
      : checkout.status === 'unknown'
        ? ['the checkout status is unknown']
        : []),
    ...imageBlockers('site', recovery.running.site, requestedSha),
    ...imageBlockers('gateway', recovery.running.gateway, requestedSha),
    ...profileBlockers(recovery.target.profile),
    ...collectorBlockers(recovery.collector),
    ...templateBlockers(recovery),
    ...(recovery.weights.observedSha256 &&
    recovery.weights.expectedSha256 &&
    recovery.weights.observedSha256 !== recovery.weights.expectedSha256
      ? ['the observed weights differ from the reviewed digest']
      : []),
    ...(carried.weightsObserved ? [] : ['the weights were not observed']),
    ...backendBlockers(carried.backend),
    ...(gate.backend.gpuLayers !== null &&
    carried.backend.gpuLayers !== null &&
    gate.backend.gpuLayers !== carried.backend.gpuLayers
      ? [
          `GPU layers differ between phases (${gate.backend.gpuLayers} vs ${carried.backend.gpuLayers})`,
        ]
      : []),
  ];
  return found.map((text) =>
    text.startsWith('GPU layers differ') ? text : RECOVERY_PREFIX + text,
  );
}

/** What the recovery phase did not independently observe, said plainly. */
function observationNotes(gate: PhaseEvidence, recovery: PhaseEvidence) {
  if (recovery.backend.observed) return [];
  if (sameInstance(gate.backend.instance, recovery.backend.instance))
    return [
      'backend not independently observed in the recovery phase; the same model process (pid ' +
        `${recovery.backend.instance?.pid}) was running, so the gate observation is carried`,
    ];
  return [
    "backend not independently observed in the recovery phase, and the model process could not be shown to be the gate's; the gate's observation is not carried",
  ];
}

/** How a phase process ended; null = it never reported an exit. */
export type PhaseStatus = Partial<
  Record<PhaseName, { exitCode: number | null; error?: string }>
>;

function exitBlockers(
  phase: PhaseName,
  evidence: PhaseEvidence | null,
  status: PhaseStatus,
) {
  if (!evidence) return [];
  const exit = status[phase];
  if (!exit || exit.exitCode === null)
    return [`the ${phase} phase exit status was not recorded`];
  return exit.exitCode === 0
    ? []
    : [`the ${phase} phase exited with code ${exit.exitCode}`];
}

/**
 * The joined receipt. The gate supplies the suite, timings and verdict, the
 * recovery supplies the recovery result; a missing phase, or phases that do
 * not match, keep it from being releasable.
 */
export function joinPhases(
  gate: PhaseEvidence | null,
  recovery: PhaseEvidence | null,
  missing: Partial<Record<PhaseName, string>> = {},
  status: PhaseStatus = {},
  /** A direct request made after the proxy was removed; wins over the phases'. */
  directRoute?: DirectRouteEvidence | null,
): Receipt & { latency: LatencyReport } {
  const base = gate ?? recovery;
  const shared: ReceiptInput & { phase?: PhaseName } = {
    ...(base ?? EMPTY_INPUT),
  };
  delete shared.phase;
  const joined = buildReceipt({
    ...shared,
    directRoute: directRoute ?? shared.directRoute,
    fixtures: gate?.fixtures ?? shared.fixtures,
    timings: gate?.timings ?? EMPTY_INPUT.timings,
    gatePassed: gate?.gatePassed ?? null,
    recovery: recovery?.recovery ?? EMPTY_INPUT.recovery,
    notes: [
      ...(gate?.notes ?? []),
      ...(gate && recovery ? observationNotes(gate, recovery) : []),
    ],
  });
  const phaseBlockers = PHASES.filter(
    (phase) => !(phase === 'gate' ? gate : recovery),
  ).map((phase) =>
    missing[phase]
      ? `the ${phase} phase is missing: ${missing[phase]}`
      : `the ${phase} phase is missing`,
  );
  const blockers = [
    ...phaseBlockers,
    ...exitBlockers('gate', gate, status),
    ...exitBlockers('recovery', recovery, status),
    ...(gate && recovery ? identityBlockers(gate, recovery) : []),
    ...(gate && recovery ? recoveryBlockers(gate, recovery) : []),
    ...(gate && recovery ? phaseDriftBlockers(gate, recovery) : []),
    ...joined.blockers,
  ];
  return {
    ...joined,
    blockers,
    releasable: blockers.length === 0,
    latency: latencyReport(joined.timings),
  };
}

/** One phase process: its evidence (if any) and how it ended. */
export interface PhaseRun {
  evidence: PhaseEvidence | null;
  exitCode: number | null;
}

/** The isolated forwarding route the release owns around both phases. */
export interface ReleaseRoute {
  close(): Promise<void> | void;
}

/** Marks a failed preparation; its text is already in the cleanup errors. */
class PreparationError extends Error {}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A receipt for an attempt that did not finish: diagnostics only. */
export function unfinishedReceipt(attemptId: string, reason: string) {
  const receipt = joinPhases(null, null);
  return {
    ...receipt,
    attemptId,
    blockers: [`attempt ${attemptId} ${reason}`, ...receipt.blockers],
    releasable: false,
  };
}

/** A phase report belongs to this attempt only if it names it. */
function attemptMismatch(evidence: PhaseEvidence, attemptId: string) {
  if (!evidence.attemptId) return 'it reported no attempt';
  return evidence.attemptId === attemptId
    ? null
    : `it reported attempt ${evidence.attemptId}, not ${attemptId}`;
}

const DIAGNOSTIC_BLOCKER =
  'a diagnostic Docker adapter cannot qualify as production evidence';

/** Cleanup records of every call, folded into the one the receipt carries. */
function foldCleanup(records: CleanupRecord[], thrown: string[]) {
  if (!records.length && !thrown.length) return undefined;
  const last = records[records.length - 1];
  const folded: CleanupRecord = {
    adapter: records.some((record) => record.adapter === 'diagnostic')
      ? 'diagnostic'
      : (last?.adapter ?? 'diagnostic'),
    restored: records.flatMap((record) => record.restored),
    failures: [...records.flatMap((record) => record.failures), ...thrown],
  };
  return folded;
}

/**
 * The one release entry point: the route (if any) is set up once before the
 * gate and closed on every exit, then the gate and the recovery each run in
 * their own isolated process, then the join. A phase that throws, reports the
 * wrong phase or another attempt counts as missing; one that exits nonzero
 * blocks even with a diagnostic report. The parent owns cleanup: it runs after
 * every phase, and after a failed route start, however the child ended.
 */
export async function runRelease<Route extends ReleaseRoute | undefined>({
  attemptId,
  prepare,
  startRoute,
  directRoute,
  cleanup,
  runPhase,
}: {
  attemptId: string;
  /** Records the Docker state this attempt may later undo; failing blocks. */
  prepare?: () => Promise<void>;
  startRoute?: () => Promise<Route>;
  /**
   * The direct proof after the proxy is removed; given the target host and
   * the public origin the phases reported. Only runs when this attempt started
   * a route.
   */
  directRoute?: (
    host: string | null,
    publicOrigin: string | null,
  ) => Promise<DirectRouteEvidence | null>;
  cleanup?: () => Promise<CleanupRecord>;
  runPhase: (phase: PhaseName, route: Route) => Promise<PhaseRun>;
}) {
  const evidence: Partial<Record<PhaseName, PhaseEvidence>> = {};
  const missing: Partial<Record<PhaseName, string>> = {};
  const status: PhaseStatus = {};
  const cleanups: CleanupRecord[] = [];
  const cleanupErrors: string[] = [];
  const runCleanup = async () => {
    if (!cleanup) return;
    try {
      cleanups.push(await cleanup());
    } catch (error) {
      cleanupErrors.push(errorText(error));
    }
  };
  let route: Route | undefined;
  let closeError: string | null = null;
  try {
    if (prepare) {
      try {
        await prepare();
      } catch (error) {
        cleanupErrors.push(
          `could not record the Docker state: ${errorText(error)}`,
        );
        throw new PreparationError();
      }
    }
    route = startRoute ? await startRoute() : undefined;
    for (const phase of PHASES) {
      try {
        const made = await runPhase(phase, route as Route);
        status[phase] = { exitCode: made.exitCode };
        const stale =
          made.evidence && attemptMismatch(made.evidence, attemptId);
        if (made.evidence && made.evidence.phase !== phase)
          missing[phase] = `it reported ${made.evidence.phase}`;
        else if (stale) missing[phase] = stale;
        else if (made.evidence) evidence[phase] = made.evidence;
        else missing[phase] = 'it wrote no usable report';
      } catch (error) {
        missing[phase] = errorText(error);
      } finally {
        await runCleanup();
      }
    }
  } catch (error) {
    const reason =
      error instanceof PreparationError
        ? 'the Docker state could not be recorded'
        : `the release route could not be set up: ${errorText(error)}`;
    for (const phase of PHASES) missing[phase] = reason;
    await runCleanup();
  } finally {
    try {
      await route?.close();
    } catch (error) {
      closeError = errorText(error);
    }
  }
  const directNotes: string[] = [];
  let direct: DirectRouteEvidence | null = null;
  if (route && directRoute && !closeError) {
    try {
      const reported = evidence.gate ?? evidence.recovery;
      direct = await directRoute(
        reported?.target.host ?? null,
        reported?.record?.browser ?? null,
      );
    } catch (error) {
      directNotes.push(`the direct request failed: ${errorText(error)}`);
    }
  }
  const joined = joinPhases(
    evidence.gate ?? null,
    evidence.recovery ?? null,
    missing,
    status,
    direct,
  );
  const record = foldCleanup(cleanups, cleanupErrors);
  const blockers = [
    ...joined.blockers,
    ...(closeError
      ? [`the release route did not close cleanly: ${closeError}`]
      : []),
    ...(record?.adapter === 'diagnostic' ? [DIAGNOSTIC_BLOCKER] : []),
    ...(record?.failures ?? []).map((failure) => `cleanup failed: ${failure}`),
  ];
  return {
    ...joined,
    notes: [...(joined.notes ?? []), ...directNotes],
    attemptId,
    ...(record ? { cleanup: record } : {}),
    blockers,
    releasable: blockers.length === 0,
  };
}
