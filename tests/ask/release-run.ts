// The release entry point's logic: the gate and the recovery run as two
// separate, quota-isolated phases; their evidence is joined into one receipt
// only when both describe the same candidate, images, weights, profile, host
// and fixture manifest. Anything else is a blocker.
import { latencyReport, type LatencyReport } from './latency.ts';
import { RESERVED_ROUTE_FLAGS } from './release-route.ts';
import {
  buildReceipt,
  type PhaseEvidence,
  type PhaseName,
  type Receipt,
  type ReceiptInput,
  type RunningImage,
} from './receipt.ts';

export const PHASES: readonly PhaseName[] = ['gate', 'recovery'];
export const CANDIDATE_FLAG = '--candidate-sha';
/** Flags the release command owns; callers must not choose them. */
export const RESERVED_PHASE_FLAGS = [
  '--gate',
  '--recovery',
  '--report',
  ...RESERVED_ROUTE_FLAGS,
];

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

const sameInstance = (
  a: PhaseEvidence['backend']['instance'],
  b: PhaseEvidence['backend']['instance'],
) => Boolean(a && b && a.pid === b.pid && a.startTime === b.startTime);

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

/** What the recovery phase did not independently observe, said plainly. */
function observationNotes(gate: PhaseEvidence, recovery: PhaseEvidence) {
  if (recovery.backend.observed) return [];
  if (sameInstance(gate.backend.instance, recovery.backend.instance))
    return [
      'backend not independently observed in the recovery phase; the same model process (pid ' +
        `${recovery.backend.instance?.pid}) was running, so the gate observation is carried`,
    ];
  return [
    "backend not independently observed in the recovery phase, and the model process could not be shown to be the gate's; the gate's observation is carried, not inferred from host or alias",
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
): Receipt & { latency: LatencyReport } {
  const base = gate ?? recovery;
  const shared: ReceiptInput & { phase?: PhaseName } = {
    ...(base ?? EMPTY_INPUT),
  };
  delete shared.phase;
  const joined = buildReceipt({
    ...shared,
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

/**
 * The one release entry point: the route (if any) is set up once before the
 * gate and closed on every exit, then the gate and the recovery each run in
 * their own isolated process, then the join. A phase that throws, or reports
 * the wrong phase, counts as missing; one that exits nonzero blocks even with
 * a diagnostic report.
 */
export async function runRelease<Route extends ReleaseRoute | undefined>({
  startRoute,
  runPhase,
}: {
  startRoute?: () => Promise<Route>;
  runPhase: (phase: PhaseName, route: Route) => Promise<PhaseRun>;
}) {
  const evidence: Partial<Record<PhaseName, PhaseEvidence>> = {};
  const missing: Partial<Record<PhaseName, string>> = {};
  const status: PhaseStatus = {};
  let route: Route | undefined;
  let closeError: string | null = null;
  try {
    route = startRoute ? await startRoute() : undefined;
    for (const phase of PHASES) {
      try {
        const made = await runPhase(phase, route as Route);
        status[phase] = { exitCode: made.exitCode };
        if (made.evidence && made.evidence.phase === phase)
          evidence[phase] = made.evidence;
        else if (made.evidence)
          missing[phase] = `it reported ${made.evidence.phase}`;
        else missing[phase] = 'it wrote no usable report';
      } catch (error) {
        missing[phase] = error instanceof Error ? error.message : String(error);
      }
    }
  } catch (error) {
    const reason = `the release route could not be set up: ${
      error instanceof Error ? error.message : String(error)
    }`;
    for (const phase of PHASES) missing[phase] = reason;
  } finally {
    try {
      await route?.close();
    } catch (error) {
      closeError = error instanceof Error ? error.message : String(error);
    }
  }
  const receipt = joinPhases(
    evidence.gate ?? null,
    evidence.recovery ?? null,
    missing,
    status,
  );
  return closeError
    ? {
        ...receipt,
        blockers: [
          ...receipt.blockers,
          `the release route did not close cleanly: ${closeError}`,
        ],
        releasable: false,
      }
    : receipt;
}
