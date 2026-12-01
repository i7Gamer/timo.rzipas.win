// Lane 1 (fail closed): a phase that exited nonzero, a wrong HTTP-200 answer,
// an observed backend that changed between phases, and a route that was not
// closed must each keep a run from being releasable.
import { describe, expect, it } from 'vitest';
import { modelGate, type GateRow } from '../../../tests/ask/gate.ts';
import {
  joinPhases,
  parsePhaseEvidence,
  runRelease,
  type PhaseRun,
} from '../../../tests/ask/release-run.ts';
import { RELEASE_EXTRAS } from './release-evidence.ts';
import type { PhaseEvidence, PhaseName } from '../../../tests/ask/receipt.ts';

const SHA = 'a'.repeat(40);
const IMAGE = { imageId: `sha256:${'1'.repeat(64)}`, revision: SHA };
const WEIGHTS = 'c'.repeat(64);
const REQUIRED = ['packaged-warm:q1#aa', 'sentinel:q2#bb'];
const PROFILE = { contextTokens: 2048 };
const INSTANCE = { pid: 4242, startTime: '2026-12-01T10:00:00Z' };
const OTHER_INSTANCE = { pid: 4343, startTime: '2026-12-01T10:05:00Z' };
const FAILED_EXIT = 1;
const EXITED_OK = { exitCode: 0 };
const WARM_P95_MS = 1_500;
const COLD_MS = 3_000;

const evidence = (
  phase: PhaseName,
  backend: Partial<PhaseEvidence['backend']> = {},
): PhaseEvidence => ({
  phase,
  attemptId: 'attempt-test',
  ...RELEASE_EXTRAS,
  deadline: { selectorMs: 6_000 },
  requestedSha: SHA,
  checkout: { commit: SHA, status: 'clean' },
  running: { site: IMAGE, gateway: IMAGE },
  target: {
    host: '192.0.2.55:8091',
    runtime: 'llama-server',
    profile: { requested: PROFILE, observed: { ...PROFILE } },
    launcherEvidence: true,
  },
  weights: {
    expectedSha256: WEIGHTS,
    observedSha256: WEIGHTS,
    manifestDigest: null,
  },
  backend: {
    claimed: 'gpu',
    observed: 'gpu',
    gpuLayers: 29,
    instance: INSTANCE,
    ...backend,
  },
  fixtures: {
    required: REQUIRED,
    attempted: phase === 'gate' ? [...REQUIRED] : [],
    completed: phase === 'gate' ? [...REQUIRED] : [],
    matched: phase === 'gate' ? [...REQUIRED] : [],
  },
  timings: {
    warmP95Ms: phase === 'gate' ? WARM_P95_MS : null,
    coldMs: COLD_MS,
  },
  recovery: { recovered: phase === 'recovery' ? true : null },
  gatePassed: phase === 'gate' ? true : null,
});

const OK = { gate: EXITED_OK, recovery: EXITED_OK };
const join = (
  recovery: PhaseEvidence | null = evidence('recovery'),
  status: Parameters<typeof joinPhases>[3] = OK,
  gate: PhaseEvidence | null = evidence('gate'),
) => joinPhases(gate, recovery, {}, status);

describe('phase exit status', () => {
  it('releases when both phases exited 0', () => {
    expect(join().releasable).toBe(true);
  });

  it('is not releasable for exit codes [1, 0]', () => {
    const receipt = join(undefined, {
      gate: { exitCode: FAILED_EXIT },
      recovery: EXITED_OK,
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain('the gate phase exited with code 1');
  });

  it('is not releasable when the recovery exited nonzero', () => {
    const receipt = join(undefined, {
      gate: EXITED_OK,
      recovery: { exitCode: FAILED_EXIT },
    });
    expect(receipt.blockers).toContain('the recovery phase exited with code 1');
  });

  it('blocks when a phase has a report but no recorded exit status', () => {
    const receipt = join(undefined, { gate: EXITED_OK });
    expect(receipt.blockers).toContain(
      'the recovery phase exit status was not recorded',
    );
  });

  it('blocks when the process never reported an exit (null)', () => {
    const receipt = join(undefined, {
      gate: { exitCode: null },
      recovery: EXITED_OK,
    });
    expect(receipt.blockers).toContain(
      'the gate phase exit status was not recorded',
    );
  });
});

describe('runRelease keeps a failed phase failed', () => {
  const run = (exits: Record<PhaseName, number | null>) =>
    runRelease({
      attemptId: 'attempt-test',
      runPhase: async (phase): Promise<PhaseRun> => ({
        evidence: evidence(phase),
        exitCode: exits[phase],
      }),
    });

  it('exit codes [1, 0] with a clean diagnostic report are not releasable', async () => {
    const receipt = await run({ gate: FAILED_EXIT, recovery: 0 });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(
      /gate phase exited with code 1/,
    );
  });

  it('releases only when every phase exited 0', async () => {
    expect((await run({ gate: 0, recovery: 0 })).releasable).toBe(true);
  });

  it('treats a missing report as a missing phase even at exit 0', async () => {
    const receipt = await runRelease({
      attemptId: 'attempt-test',
      runPhase: async (): Promise<PhaseRun> => ({
        evidence: null,
        exitCode: 0,
      }),
    });
    expect(receipt.blockers.join('\n')).toMatch(
      /gate phase is missing: it wrote no usable report/,
    );
  });
});

describe('a wrong HTTP-200 answer', () => {
  const row = (over: Partial<GateRow> = {}): GateRow => ({
    suite: 'held-out',
    locale: 'en',
    route: 'local',
    httpStatus: 200,
    status: 'answer',
    resultMode: 'local',
    match: true,
    ms: 500,
    modelCalls: 1,
    ...over,
  });
  const sentinel = row({ expectedMode: 'local', requiresModelCall: true });
  const probe = (ms: number) => ({
    httpStatus: 200,
    status: 'answer',
    mode: 'local',
    ms,
    ids: ['spotify-python'],
    citations: [{ id: 'spotify-code' }],
    modelCalls: 1,
  });
  const cold = {
    residency: 'unloaded' as const,
    startupToReadyMs: 1_000,
    postReady: probe(500),
    cold: probe(800),
  };

  it('passes the gate when every answer matches', () => {
    expect(modelGate([sentinel, row()], cold).passed).toBe(true);
  });

  it('fails the gate for a correct sentinel plus a wrong HTTP-200 extra', () => {
    const result = modelGate([sentinel, row({ match: false })], cold);
    expect(result.passed).toBe(false);
    expect(result.failures).toContain(
      '1/2 answers did not match their expectation',
    );
  });

  it('does not count a transport failure as a wrong answer too', () => {
    const result = modelGate(
      [sentinel, row({ httpStatus: 503, match: false })],
      cold,
    );
    expect(result.failures.join('\n')).not.toMatch(/did not match/);
    expect(result.failures.join('\n')).toMatch(/timed out or failed/);
  });

  it('blocks the receipt when completed is not matched', () => {
    const gate = evidence('gate');
    gate.fixtures = { ...gate.fixtures, matched: [REQUIRED[0]] };
    const receipt = join(undefined, OK, gate);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      '1 of 2 required fixtures got a wrong answer',
    );
  });

  it('keeps attempted, completed and matched apart', () => {
    const gate = evidence('gate');
    gate.fixtures = {
      required: REQUIRED,
      attempted: [...REQUIRED],
      completed: [REQUIRED[0]],
      matched: [REQUIRED[0]],
    };
    const blockers = join(undefined, OK, gate).blockers;
    expect(blockers).toContain(
      '1 of 2 required fixtures did not complete over HTTP',
    );
    expect(blockers.join('\n')).not.toMatch(/wrong answer/);
  });

  it('does not let a passing cold or recovery check override it', () => {
    const gate = evidence('gate');
    gate.fixtures = { ...gate.fixtures, matched: [] };
    const receipt = join(evidence('recovery'), OK, gate);
    expect(receipt.recovery.recovered).toBe(true);
    expect(receipt.timings.coldMs).toBe(COLD_MS);
    expect(receipt.releasable).toBe(false);
  });

  it('requires the matched list in a phase report', () => {
    const report = { phaseEvidence: evidence('gate') };
    expect(parsePhaseEvidence(report, 'gate')).not.toBeNull();
    const fixtures: Partial<ReturnType<typeof evidence>['fixtures']> = {
      ...evidence('gate').fixtures,
    };
    delete fixtures.matched;
    expect(
      parsePhaseEvidence(
        { phaseEvidence: { ...evidence('gate'), fixtures } },
        'gate',
      ),
    ).toBeNull();
  });

  it('blocks a run with no required fixtures at all', () => {
    const gate = evidence('gate');
    gate.fixtures = { required: [], attempted: [], completed: [], matched: [] };
    const recovery = evidence('recovery');
    recovery.fixtures = { ...gate.fixtures };
    expect(join(recovery, OK, gate).blockers).toContain(
      'no required fixtures were defined',
    );
  });
});

describe('backend agreement between phases', () => {
  it('blocks a CPU gate followed by a GPU recovery', () => {
    const receipt = joinPhases(
      evidence('gate', { claimed: 'cpu', observed: 'cpu', gpuLayers: null }),
      evidence('recovery', { claimed: 'cpu', observed: 'gpu' }),
      {},
      OK,
    );
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'observed backend differs between phases',
    );
  });

  it('blocks a different claimed backend', () => {
    const receipt = join(
      evidence('recovery', { claimed: 'cpu', observed: 'gpu' }),
    );
    expect(receipt.blockers).toContain(
      'claimed backend differs between phases',
    );
  });

  it('blocks a different model process', () => {
    const receipt = join(evidence('recovery', { instance: OTHER_INSTANCE }));
    expect(receipt.blockers).toContain('model process differs between phases');
  });

  it('labels a missing recovery observation with the same process', () => {
    const receipt = join(evidence('recovery', { observed: null }));
    expect(receipt.releasable).toBe(true);
    expect(receipt.notes?.join('\n')).toMatch(
      /not independently observed in the recovery phase; the same model process \(pid 4242\)/,
    );
  });

  it('labels a missing recovery observation without process evidence', () => {
    const receipt = join(
      evidence('recovery', { observed: null, instance: null }),
    );
    expect(receipt.notes?.join('\n')).toMatch(
      /not independently observed in the recovery phase, and the model process could not be shown/,
    );
  });

  it('does not infer a backend for a missing recovery observation', () => {
    const receipt = join(evidence('recovery', { observed: null }));
    expect(receipt.backend.observed).toBe('gpu');
    expect(receipt.backend.instance).toEqual(INSTANCE);
  });

  it('adds no note when both phases observed the same backend', () => {
    expect(join().notes).toEqual([]);
  });
});

describe('the release-owned route', () => {
  const route = () => {
    const events: string[] = [];
    return {
      events,
      startRoute: async () => {
        events.push('open');
        return { close: () => void events.push('close') };
      },
    };
  };
  const phases = (events: string[]) => async (phase: PhaseName) => {
    events.push(`phase:${phase}`);
    return { evidence: evidence(phase), exitCode: 0 };
  };

  it('opens once before the gate, reuses it and closes after recovery', async () => {
    const { events, startRoute } = route();
    const receipt = await runRelease({
      attemptId: 'attempt-test',
      startRoute,
      runPhase: phases(events),
    });
    expect(events).toEqual(['open', 'phase:gate', 'phase:recovery', 'close']);
    expect(receipt.releasable).toBe(true);
  });

  it('hands the same route to both phases', async () => {
    const seen: unknown[] = [];
    const shared = { close: () => undefined };
    await runRelease({
      attemptId: 'attempt-test',
      startRoute: async () => shared,
      runPhase: async (phase, given) => {
        seen.push(given);
        return { evidence: evidence(phase), exitCode: 0 };
      },
    });
    expect(seen).toEqual([shared, shared]);
  });

  it('closes the route when a phase throws', async () => {
    const { events, startRoute } = route();
    const receipt = await runRelease({
      attemptId: 'attempt-test',
      startRoute,
      runPhase: async () => {
        throw new Error('boom');
      },
    });
    expect(events).toEqual(['open', 'close']);
    expect(receipt.releasable).toBe(false);
  });

  it('runs nothing and blocks when the route cannot be set up', async () => {
    const ran: string[] = [];
    const receipt = await runRelease({
      attemptId: 'attempt-test',
      startRoute: async () => {
        throw new Error('port busy');
      },
      runPhase: async (phase) => {
        ran.push(phase);
        return { evidence: evidence(phase), exitCode: 0 };
      },
    });
    expect(ran).toEqual([]);
    expect(receipt.blockers.join('\n')).toMatch(
      /the release route could not be set up: port busy/,
    );
  });

  it('blocks when the route does not close cleanly', async () => {
    const receipt = await runRelease({
      attemptId: 'attempt-test',
      startRoute: async () => ({
        close: () => {
          throw new Error('still open');
        },
      }),
      runPhase: phases([]),
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'the release route did not close cleanly: still open',
    );
  });

  it('runs without a route when none is wanted', async () => {
    const receipt = await runRelease({
      attemptId: 'attempt-test',
      runPhase: phases([]),
    });
    expect(receipt.releasable).toBe(true);
  });
});
