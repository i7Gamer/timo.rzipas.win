// Fix 3, items 1 and 2: one accountable receipt per release attempt. A unique
// attempt ID, per-attempt phase paths, and gate and recovery identities that
// are validated independently (the three mismatched-recovery probes).
import { describe, expect, it } from 'vitest';
import {
  ATTEMPT_FLAG,
  RESERVED_PHASE_FLAGS,
  attemptPaths,
  joinPhases,
  newAttemptId,
  runRelease,
  unfinishedReceipt,
} from '../../../tests/ask/release-run.ts';
import type { PhaseEvidence, PhaseName } from '../../../tests/ask/receipt.ts';
import {
  ATTEMPT,
  GPU_LAYERS,
  OTHER_ATTEMPT,
  OTHER_INSTANCE,
  evidence,
  image,
} from './release-evidence.ts';

const OK = { gate: { exitCode: 0 }, recovery: { exitCode: 0 } };
const join = (recovery: PhaseEvidence | null, gate = evidence('gate')) =>
  joinPhases(gate, recovery, {}, OK);

describe('attempt identity', () => {
  it('makes a distinct, path-safe ID for every attempt', () => {
    const ids = Array.from({ length: 50 }, () => newAttemptId());
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^attempt-[0-9A-Za-z-]+$/);
  });

  it('gives each attempt its own phase and receipt paths', () => {
    const one = attemptPaths('out/receipt.json', ATTEMPT);
    const other = attemptPaths('out/receipt.json', OTHER_ATTEMPT);
    expect(one.gate).not.toBe(other.gate);
    expect(one.recovery).not.toBe(other.recovery);
    expect(one.gate).toContain(ATTEMPT);
    expect(one.gate).not.toBe(one.recovery);
  });

  it('reserves the attempt flag for the release command', () => {
    expect(RESERVED_PHASE_FLAGS).toContain(ATTEMPT_FLAG);
  });

  it('records the attempt on the receipt', async () => {
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      runPhase: async (phase: PhaseName) => ({
        evidence: evidence(phase),
        exitCode: 0,
      }),
    });
    expect(receipt.attemptId).toBe(ATTEMPT);
    expect(receipt.blockers).toEqual([]);
    expect(receipt.releasable).toBe(true);
  });

  it.each(['gate', 'recovery'] as const)(
    'does not accept an earlier attempt’s %s report as this attempt’s',
    async (stale) => {
      const receipt = await runRelease({
        attemptId: ATTEMPT,
        runPhase: async (phase: PhaseName) => ({
          evidence:
            phase === stale
              ? evidence(phase, { attemptId: OTHER_ATTEMPT })
              : evidence(phase),
          exitCode: 0,
        }),
      });
      expect(receipt.releasable).toBe(false);
      expect(receipt.blockers.join('\n')).toContain(
        `the ${stale} phase is missing: it reported attempt ${OTHER_ATTEMPT}, not ${ATTEMPT}`,
      );
    },
  );

  it('does not accept a report that names no attempt', async () => {
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      runPhase: async (phase: PhaseName) => ({
        evidence: { ...evidence(phase), attemptId: undefined },
        exitCode: 0,
      }),
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/reported no attempt/);
  });

  it('an unfinished attempt is diagnostics only and names itself', () => {
    const receipt = unfinishedReceipt(ATTEMPT, 'was interrupted');
    expect(receipt.attemptId).toBe(ATTEMPT);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toContain(
      `attempt ${ATTEMPT} was interrupted`,
    );
  });
});

describe('recovery identity is validated on its own', () => {
  it('releases when both phases are complete and agree', () => {
    expect(join(evidence('recovery')).blockers).toEqual([]);
  });

  it('probe (a): a recovery with no process, backend or weight evidence blocks', () => {
    const receipt = join(
      evidence('recovery', {
        backend: {
          claimed: 'gpu',
          observed: null,
          gpuLayers: null,
          instance: null,
        },
        weights: { observedSha256: null },
      }),
    );
    expect(receipt.releasable).toBe(false);
    const text = receipt.blockers.join('\n');
    expect(text).toMatch(/recovery phase: .*backend was not observed/);
    expect(text).toMatch(/recovery phase: .*weights were not observed/);
  });

  it('probe (b): a recovery from a dirty checkout blocks', () => {
    const receipt = join(
      evidence('recovery', { checkout: { status: 'dirty' } }),
    );
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'recovery phase: the checkout has uncommitted changes',
    );
  });

  it('probe (c): a recovery with 0 GPU layers where the gate showed 29 blocks', () => {
    const receipt = join(
      evidence('recovery', {
        backend: { claimed: 'gpu', observed: 'gpu', gpuLayers: 0 },
      }),
    );
    expect(receipt.releasable).toBe(false);
    const text = receipt.blockers.join('\n');
    expect(text).toMatch(/recovery phase: a GPU is claimed but its offloaded/);
    expect(text).toContain(
      `GPU layers differ between phases (${GPU_LAYERS} vs 0)`,
    );
  });

  it('a gate that looks fine cannot hide a recovery checkout at another commit', () => {
    const receipt = join(
      evidence('recovery', {
        checkout: { commit: 'f'.repeat(40), status: 'clean' },
      }),
    );
    expect(receipt.blockers.join('\n')).toMatch(
      /recovery phase: the checkout is at f+, not the requested/,
    );
  });

  it('checks the recovery’s own running images and profile', () => {
    const receipt = join(
      evidence('recovery', {
        running: { site: image(null) },
        target: { profile: null },
      }),
    );
    const text = receipt.blockers.join('\n');
    expect(text).toMatch(
      /recovery phase: the running site image .* no embedded/,
    );
    expect(text).toMatch(
      /recovery phase: the effective profile was not observed/,
    );
  });

  it('carries the stable backend and weights only across the same process', () => {
    const carried = join(
      evidence('recovery', {
        backend: { observed: null, gpuLayers: null },
        weights: { observedSha256: null },
      }),
    );
    expect(carried.releasable).toBe(true);
    expect(carried.notes?.join('\n')).toMatch(
      /same model process \(pid 4242\)/,
    );

    const other = join(
      evidence('recovery', {
        backend: {
          observed: null,
          gpuLayers: null,
          instance: OTHER_INSTANCE,
        },
        weights: { observedSha256: null },
      }),
    );
    expect(other.releasable).toBe(false);
    expect(other.blockers).toContain('model process differs between phases');
  });

  it('a recovery observation that differs is never replaced by the gate’s', () => {
    const receipt = join(
      evidence('recovery', {
        weights: { observedSha256: 'd'.repeat(64) },
      }),
    );
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/weights differ/);
  });
});
