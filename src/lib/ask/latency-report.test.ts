// Lane 1: warm p95 is reported against Timo's 2 s target as well as the 4 s
// gate, and the llama cold start is reported in both scopes.
import { describe, expect, it } from 'vitest';
import { MODEL_GATE, TARGET_WARM_P95_MS } from '../../../tests/ask/gate.ts';
import { latencyLines, latencyReport } from '../../../tests/ask/latency.ts';

const COLD = 3_000;
const RESTART = 9_000;

describe('latencyReport', () => {
  it('keeps the gate threshold and adds the tighter target', () => {
    expect(MODEL_GATE.warmP95Ms).toBe(4_000);
    expect(TARGET_WARM_P95_MS).toBe(2_000);
  });

  it('meets both when under the target', () => {
    const report = latencyReport({ warmP95Ms: 1_500, coldMs: COLD });
    expect(report.meetsTarget).toBe(true);
    expect(report.meetsGate).toBe(true);
  });

  it('is within the gate but misses the target between the two', () => {
    const report = latencyReport({ warmP95Ms: 3_000, coldMs: COLD });
    expect(report.meetsTarget).toBe(false);
    expect(report.meetsGate).toBe(true);
    expect(latencyLines(report)[0]).toMatch(
      /misses the 2000 ms target, within/,
    );
  });

  it('misses both over the gate', () => {
    const report = latencyReport({ warmP95Ms: 5_000, coldMs: COLD });
    expect(report.meetsTarget).toBe(false);
    expect(report.meetsGate).toBe(false);
    expect(latencyLines(report)[0]).toMatch(/over the 4000 ms gate/);
  });

  it('does not count exactly the target as meeting it', () => {
    const report = latencyReport({
      warmP95Ms: TARGET_WARM_P95_MS,
      coldMs: COLD,
    });
    expect(report.meetsTarget).toBe(false);
  });

  it('says not measured without a warm value', () => {
    const report = latencyReport({ warmP95Ms: null, coldMs: null });
    expect(report.meetsTarget).toBeNull();
    expect(report.meetsGate).toBeNull();
    expect(latencyLines(report)).toEqual([
      'warm p95: not measured',
      'cold, restart to ready: not measured',
      'cold, restart to first answer: not measured',
      'cold, first request after ready: not measured',
    ]);
  });

  it('reports both cold scopes', () => {
    const report = latencyReport({
      warmP95Ms: 1_000,
      coldMs: COLD,
      coldRestartToAnswerMs: RESTART,
    });
    expect(report.coldAfterReadyMs).toBe(COLD);
    expect(report.coldRestartToAnswerMs).toBe(RESTART);
    expect(latencyLines(report).join('\n')).toMatch(
      /restart to first answer: 9000 ms[\s\S]*first request after ready: 3000 ms/,
    );
  });
});
