// Lane 1 P1: one release entry point runs the gate and the recovery as two
// separate phases and joins them only when they describe the same candidate.
// Every case goes through runRelease, the same function the command uses.
import { describe, expect, it } from 'vitest';
import {
  RESERVED_PHASE_FLAGS,
  joinPhases,
  parsePhaseEvidence,
  phaseArgs,
  runRelease,
} from '../../../tests/ask/release-run.ts';
import { directProof, INSTANCE, RELEASE_EXTRAS } from './release-evidence.ts';
import type {
  PhaseEvidence,
  PhaseName,
  RunningImage,
} from '../../../tests/ask/receipt.ts';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const IMAGE_ID = `sha256:${'1'.repeat(64)}`;
const OTHER_IMAGE_ID = `sha256:${'2'.repeat(64)}`;
const WEIGHTS = 'c'.repeat(64);
const OTHER_WEIGHTS = 'd'.repeat(64);
const ALIAS = `qwen3-1.7b@sha256-${'c'.repeat(64)}`;
const REQUIRED = ['gate:q1', 'gate:q2', 'held-out:q3'];
const PROFILE = { alias: ALIAS, contextTokens: 2048, parallelSlots: 1 };
const WARM_P95_MS = 2_000;
const COLD_MS = 3_000;
const image = (id = IMAGE_ID, revision: string | null = SHA): RunningImage => ({
  imageId: id,
  revision,
});

const gateEvidence = (): PhaseEvidence => ({
  phase: 'gate',
  attemptId: 'attempt-test',
  ...RELEASE_EXTRAS,
  deadline: { selectorMs: 6_000 },
  requestedSha: SHA,
  checkout: { commit: SHA, status: 'clean' },
  running: { site: image(), gateway: image() },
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
    claimed: 'cpu',
    observed: 'cpu',
    gpuLayers: null,
    instance: INSTANCE,
  },
  fixtures: {
    required: REQUIRED,
    attempted: [...REQUIRED],
    completed: [...REQUIRED],
    matched: [...REQUIRED],
  },
  timings: { warmP95Ms: WARM_P95_MS, coldMs: COLD_MS },
  recovery: { recovered: null },
  gatePassed: true,
});

const recoveryEvidence = (): PhaseEvidence => ({
  ...gateEvidence(),
  phase: 'recovery',
  fixtures: { required: REQUIRED, attempted: [], completed: [], matched: [] },
  timings: { warmP95Ms: null, coldMs: null },
  recovery: { recovered: true },
  gatePassed: null,
});

const OK_STATUS = { gate: { exitCode: 0 }, recovery: { exitCode: 0 } };

type Evidence = PhaseEvidence | null | Error;
function release(
  gate: (e: PhaseEvidence) => Evidence = (e) => e,
  recovery: (e: PhaseEvidence) => Evidence = (e) => e,
) {
  const order: string[] = [];
  return runRelease({
    attemptId: 'attempt-test',
    runPhase: async (phase: PhaseName) => {
      order.push(`start:${phase}`);
      await Promise.resolve();
      order.push(`end:${phase}`);
      const made =
        phase === 'gate' ? gate(gateEvidence()) : recovery(recoveryEvidence());
      if (made instanceof Error) throw made;
      return { evidence: made, exitCode: 0 };
    },
  }).then((receipt) => ({ receipt, order }));
}

describe('runRelease', () => {
  it('releases a genuine all-green gate + recovery run', async () => {
    const { receipt, order } = await release();
    expect(receipt.blockers).toEqual([]);
    expect(receipt.releasable).toBe(true);
    expect(receipt.recovery.recovered).toBe(true);
    expect(receipt.gatePassed).toBe(true);
    expect(receipt.timings).toEqual({
      warmP95Ms: WARM_P95_MS,
      coldMs: COLD_MS,
    });
    // Quota isolation: the recovery starts only after the gate has ended.
    expect(order).toEqual([
      'start:gate',
      'end:gate',
      'start:recovery',
      'end:recovery',
    ]);
  });

  it.each([
    [
      'a stale gateway image under a fresh label',
      (e: PhaseEvidence) => ({
        ...e,
        running: { ...e.running, gateway: image(IMAGE_ID, OTHER_SHA) },
      }),
      /gateway image .*embeds revision/,
    ],
    [
      'a missing profile',
      (e: PhaseEvidence) => ({
        ...e,
        target: { ...e.target, profile: null },
      }),
      /effective profile/,
    ],
    [
      'an incomplete suite',
      (e: PhaseEvidence) => ({
        ...e,
        fixtures: {
          ...e.fixtures,
          attempted: [REQUIRED[0]],
          completed: [REQUIRED[0]],
          matched: [REQUIRED[0]],
        },
      }),
      /2 of 3 required fixtures did not run/,
    ],
    [
      'a failed gate',
      (e: PhaseEvidence) => ({ ...e, gatePassed: false }),
      /gate did not pass/,
    ],
  ])('rejects %s in the gate phase', async (_name, change, message) => {
    const { receipt } = await release(change);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(message);
  });

  it('rejects a missing recovery phase', async () => {
    const { receipt } = await release(undefined, () => null);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/recovery phase is missing/);
  });

  it('rejects a missing gate phase', async () => {
    const { receipt } = await release(() => null);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/gate phase is missing/);
  });

  it('records a phase that threw as missing, with its reason', async () => {
    const { receipt } = await release(undefined, () => new Error('boom'));
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(
      /recovery phase is missing: boom/,
    );
  });

  it('rejects a recovery that did not recover', async () => {
    const { receipt } = await release(undefined, (e) => ({
      ...e,
      recovery: { recovered: false },
    }));
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/recovery evidence/);
  });

  it.each([
    [
      'another candidate',
      (e: PhaseEvidence) => ({ ...e, requestedSha: OTHER_SHA }),
      /candidate differs between phases/,
    ],
    [
      'another site image',
      (e: PhaseEvidence) => ({
        ...e,
        running: { ...e.running, site: image(OTHER_IMAGE_ID) },
      }),
      /site image differs between phases/,
    ],
    [
      'another gateway image',
      (e: PhaseEvidence) => ({
        ...e,
        running: { ...e.running, gateway: image(OTHER_IMAGE_ID) },
      }),
      /gateway image differs between phases/,
    ],
    [
      'another host',
      (e: PhaseEvidence) => ({
        ...e,
        target: { ...e.target, host: '192.0.2.99:8091' },
      }),
      /target host differs between phases/,
    ],
    [
      'another runtime',
      (e: PhaseEvidence) => ({
        ...e,
        target: { ...e.target, runtime: 'ollama' },
      }),
      /runtime differs between phases/,
    ],
    [
      'another requested profile',
      (e: PhaseEvidence) => ({
        ...e,
        target: {
          ...e.target,
          profile: {
            requested: { ...PROFILE, contextTokens: 4096 },
            observed: { ...PROFILE, contextTokens: 4096 },
          },
        },
      }),
      /requested profile differs between phases/,
    ],
    [
      'another observed profile',
      (e: PhaseEvidence) => ({
        ...e,
        target: {
          ...e.target,
          profile: {
            requested: PROFILE,
            observed: { ...PROFILE, parallelSlots: 4 },
          },
        },
      }),
      /observed profile differs between phases/,
    ],
    [
      'other reviewed weights',
      (e: PhaseEvidence) => ({
        ...e,
        weights: { ...e.weights, expectedSha256: OTHER_WEIGHTS },
      }),
      /weights differ between phases/,
    ],
    [
      'other observed weights',
      (e: PhaseEvidence) => ({
        ...e,
        weights: { ...e.weights, observedSha256: OTHER_WEIGHTS },
      }),
      /weights differ between phases/,
    ],
    [
      'another fixture manifest',
      (e: PhaseEvidence) => ({
        ...e,
        fixtures: { ...e.fixtures, required: [...REQUIRED, 'extra:x'] },
      }),
      /fixture manifest differs between phases/,
    ],
  ])('rejects a recovery phase from %s', async (_name, change, message) => {
    const { receipt } = await release(undefined, change);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(message);
  });

  it('compares the manifest as a set, not by order', async () => {
    const { receipt } = await release(undefined, (e) => ({
      ...e,
      fixtures: { ...e.fixtures, required: [...REQUIRED].reverse() },
    }));
    expect(receipt.releasable).toBe(true);
  });

  it('does not mistake an unobserved recovery weight for a mismatch when the process is the same', async () => {
    const instance = { pid: 4242, startTime: '2026-12-01T10:00:00Z' };
    const withInstance = (e: PhaseEvidence): PhaseEvidence => ({
      ...e,
      backend: { ...e.backend, instance },
    });
    const { receipt } = await release(withInstance, (e) => ({
      ...withInstance(e),
      weights: { ...e.weights, observedSha256: null },
    }));
    expect(receipt.releasable).toBe(true);
  });

  it('blocks an unobserved recovery weight when the process cannot be shown to be the gate’s', async () => {
    const { receipt } = await release(undefined, (e) => ({
      ...e,
      weights: { ...e.weights, observedSha256: null },
      backend: { ...e.backend, instance: null },
    }));
    expect(receipt.blockers.join('\n')).toMatch(
      /recovery phase: the weights were not observed/,
    );
  });

  it('rejects a report labelled as the wrong phase', async () => {
    const { receipt } = await release((e) => ({ ...e, phase: 'recovery' }));
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/gate phase is missing/);
  });
});

describe('joinPhases', () => {
  it('keeps the blockers of both phases and of the join', () => {
    const gate = { ...gateEvidence(), requestedSha: null };
    const receipt = joinPhases(gate, null, {}, { gate: { exitCode: 0 } });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain('no candidate SHA was requested');
    expect(receipt.blockers.join('\n')).toMatch(/recovery phase is missing/);
  });

  it('blocks phases that ran with different selector deadlines', () => {
    const gate = gateEvidence();
    const recovery = {
      ...recoveryEvidence(),
      deadline: { selectorMs: 8_000 },
    };
    const receipt = joinPhases(gate, recovery, {}, OK_STATUS);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(
      /different selector deadlines \(6000 ms and 8000 ms\)/,
    );
  });

  it.each([
    ['the gate', { deadline: { selectorMs: null } }, {}],
    ['the recovery', {}, { deadline: { selectorMs: null } }],
    ['the recovery (absent)', {}, { deadline: undefined }],
  ])('blocks when %s did not attest a deadline', (_name, g, r) => {
    const receipt = joinPhases(
      { ...gateEvidence(), ...g },
      { ...recoveryEvidence(), ...r },
      {},
      OK_STATUS,
    );
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'a phase did not attest the selector deadline',
    );
  });

  it('adds no drift blocker when both phases ran the same deadline', () => {
    const receipt = joinPhases(
      gateEvidence(),
      recoveryEvidence(),
      {},
      OK_STATUS,
    );
    expect(receipt.blockers.join('\n')).not.toMatch(/deadline/);
  });

  it('is still diagnostic when both phases are missing', () => {
    const receipt = joinPhases(null, null);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/gate phase is missing/);
  });
});

describe('parsePhaseEvidence', () => {
  it('accepts a report that carries its phase evidence', () => {
    const evidence = gateEvidence();
    expect(parsePhaseEvidence({ phaseEvidence: evidence }, 'gate')).toEqual(
      evidence,
    );
  });
  it.each([
    [null],
    [{}],
    [{ phaseEvidence: null }],
    [{ phaseEvidence: { phase: 'recovery' } }],
    [{ phaseEvidence: { ...gateEvidence(), phase: 'recovery' } }],
    [{ phaseEvidence: { ...gateEvidence(), fixtures: 'x' } }],
    [{ phaseEvidence: { ...gateEvidence(), target: null } }],
    [{ phaseEvidence: { ...gateEvidence(), running: null } }],
  ])('rejects %j', (report) => {
    expect(parsePhaseEvidence(report, 'gate')).toBeNull();
  });
});

describe('phaseArgs', () => {
  const COMMON = [
    '--http',
    'http://127.0.0.1:18093',
    '--reset-compose-project',
    'ask-release',
    '--candidate-sha',
    SHA,
  ];
  it('adds the phase flag and its own report path', () => {
    expect(phaseArgs(COMMON, 'gate', 'g.json')).toEqual([
      ...COMMON,
      '--gate',
      '--report',
      'g.json',
    ]);
    expect(phaseArgs(COMMON, 'recovery', 'r.json')).toEqual([
      ...COMMON,
      '--recovery',
      '--report',
      'r.json',
    ]);
  });
  it('adds phase-only route arguments after the report, per phase', () => {
    expect(
      phaseArgs(COMMON, 'recovery', 'r.json', ['--route-control', 'ipc']),
    ).toEqual([
      ...COMMON,
      '--recovery',
      '--report',
      'r.json',
      '--route-control',
      'ipc',
    ]);
    expect(phaseArgs(COMMON, 'gate', 'g.json', [])).toEqual(
      phaseArgs(COMMON, 'gate', 'g.json'),
    );
  });
  it.each(['--forwarded-model-url', '--route-control'])(
    'reserves the route flag %s for the release',
    (flag) => {
      expect(RESERVED_PHASE_FLAGS).toContain(flag);
    },
  );
  it.each(RESERVED_PHASE_FLAGS)('refuses a caller-chosen %s', (flag) => {
    expect(() => phaseArgs([...COMMON, flag], 'gate', 'g.json')).toThrow(
      /chooses the phases/,
    );
  });
  it('requires a candidate SHA', () => {
    expect(() => phaseArgs(COMMON.slice(0, 4), 'gate', 'g.json')).toThrow(
      /--candidate-sha/,
    );
  });
});

describe('the direct route after the proxy is removed', () => {
  const HOST = '192.0.2.55:8091';
  const proxied = (e: PhaseEvidence): PhaseEvidence => ({
    ...e,
    directRoute: null,
  });
  const run = (
    directRoute?: (host: string | null) => Promise<unknown>,
    withRoute = true,
  ) => {
    const events: string[] = [];
    return runRelease({
      attemptId: 'attempt-test',
      startRoute: withRoute
        ? async () => ({ close: () => void events.push('close') })
        : undefined,
      directRoute: directRoute
        ? async (host) => {
            events.push('direct');
            return directRoute(host) as never;
          }
        : undefined,
      runPhase: async (phase: PhaseName) => ({
        evidence: proxied(
          phase === 'gate' ? gateEvidence() : recoveryEvidence(),
        ),
        exitCode: 0,
      }),
    }).then((receipt) => ({ receipt, events }));
  };

  it('stays staging only without a direct request', async () => {
    const { receipt } = await run();
    expect(receipt.stagingOnly).toBe(true);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/staging only: no direct/);
  });

  it('is production evidence after one direct request that used the model', async () => {
    const { receipt, events } = await run(async (host) => {
      expect(host).toBe(HOST);
      return { host, modelCalls: 1, proof: directProof() };
    });
    expect(events).toEqual(['close', 'direct']);
    expect(receipt.directRoute).toEqual({
      host: HOST,
      modelCalls: 1,
      proof: directProof(),
    });
    expect(receipt.stagingOnly).toBe(false);
    expect(receipt.blockers).toEqual([]);
    expect(receipt.releasable).toBe(true);
  });

  it.each([
    ['used no model', { host: HOST, modelCalls: 0 }, /did not use the model/],
    ['reached another host', { host: 'x:1', modelCalls: 1 }, /not the target/],
    ['returned nothing', null, /no direct request/],
    [
      'carries no direct stack proof',
      { host: HOST, modelCalls: 1 },
      /no explicitly configured direct stack/,
    ],
  ])('stays staging only when the request %s', async (_name, made, text) => {
    const { receipt } = await run(async () => made);
    expect(receipt.stagingOnly).toBe(true);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(text);
  });

  it('stays staging only, and says why, when the request throws', async () => {
    const { receipt } = await run(async () => {
      throw new Error('connection refused');
    });
    expect(receipt.stagingOnly).toBe(true);
    expect(receipt.notes?.join('\n')).toMatch(
      /direct request failed: connection refused/,
    );
  });

  it('makes no direct request when no route was started', async () => {
    const { receipt, events } = await run(async () => null, false);
    expect(events).toEqual([]);
    expect(receipt.stagingOnly).toBe(true);
  });
});
