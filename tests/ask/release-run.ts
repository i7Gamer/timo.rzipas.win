// The release entry point's logic: the gate and the recovery run as two
// separate, quota-isolated phases; their evidence is joined into one receipt
// only when both describe the same candidate, images, weights, profile, host
// and fixture manifest. Anything else is a blocker.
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
export const RESERVED_PHASE_FLAGS = ['--gate', '--recovery', '--report'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const EMPTY_INPUT: ReceiptInput = {
  requestedSha: null,
  checkout: { commit: null, status: 'unknown' },
  running: { site: null, gateway: null },
  target: { host: null, runtime: '', profile: null, launcherEvidence: null },
  weights: { expectedSha256: null, observedSha256: null, manifestDigest: null },
  backend: { claimed: 'cpu', observed: null, gpuLayers: null },
  fixtures: { required: [], attempted: [], completed: [] },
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
    ['required', 'attempted', 'completed'].every((key) =>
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

/** The evaluator arguments of one phase: the shared ones plus its own. */
export function phaseArgs(
  common: readonly string[],
  phase: PhaseName,
  reportPath: string,
) {
  const reserved = RESERVED_PHASE_FLAGS.find((flag) => common.includes(flag));
  if (reserved)
    throw new Error(
      `the release command chooses the phases and report paths itself; remove ${reserved}`,
    );
  if (!common.includes(CANDIDATE_FLAG))
    throw new Error(`${CANDIDATE_FLAG} <sha> is required for a release`);
  return [...common, `--${phase}`, '--report', reportPath];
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
      'fixture manifest differs',
      !sameSet(gate.fixtures.required, recovery.fixtures.required),
    ],
  ];
  return checks
    .filter(([, different]) => different)
    .map(([name]) => `${name} between phases`);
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
): Receipt {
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
    ...(gate && recovery ? identityBlockers(gate, recovery) : []),
    ...joined.blockers,
  ];
  return { ...joined, blockers, releasable: blockers.length === 0 };
}

/**
 * The one release entry point: the gate, then the recovery, each in its own
 * isolated run, then the join. A phase that throws or reports the wrong phase
 * counts as missing.
 */
export async function runRelease({
  runPhase,
}: {
  runPhase: (phase: PhaseName) => Promise<PhaseEvidence | null>;
}): Promise<Receipt> {
  const evidence: Partial<Record<PhaseName, PhaseEvidence>> = {};
  const missing: Partial<Record<PhaseName, string>> = {};
  for (const phase of PHASES) {
    try {
      const made = await runPhase(phase);
      if (made && made.phase === phase) evidence[phase] = made;
      else if (made) missing[phase] = `it reported ${made.phase}`;
    } catch (error) {
      missing[phase] = error instanceof Error ? error.message : String(error);
    }
  }
  return joinPhases(evidence.gate ?? null, evidence.recovery ?? null, missing);
}
