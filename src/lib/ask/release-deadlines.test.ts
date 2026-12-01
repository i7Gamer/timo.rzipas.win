// Fix 3, item 3: the deadline policy the release certifies. Exactly a 6,000 ms
// selector deadline, a hard per-call limit that p95 cannot hide, a 2 s target
// met only strictly under it, and separate cold-path numbers.
import { describe, expect, it } from 'vitest';
import {
  MODEL_GATE,
  TARGET_WARM_P95_MS,
  callTimings,
  coldGate,
  coldPreferenceNotes,
  modelGate,
  selectorDeadlineBlockers,
  selectorDeadlineFromEnv,
  type ColdMeasurement,
  type GateRow,
} from '../../../tests/ask/gate.ts';
import { latencyLines, latencyReport } from '../../../tests/ask/latency.ts';
import { buildReceipt } from '../../../tests/ask/receipt.ts';
import { parseSelectorTimeout } from '../../../services/ask/server.ts';
import { evidence } from './release-evidence.ts';

const WARM_CALLS = 19;
const TYPICAL_MS = 1_100;
const SLOW_CALL_MS = 7_500;
const COLD_OK: ColdMeasurement = {
  residency: 'unloaded',
  startupToReadyMs: 12_000,
  postReady: {
    httpStatus: 200,
    status: 'answer',
    mode: 'local',
    ms: 1_000,
    ids: ['spotify-python'],
    citations: [{ id: 'spotify-code' }],
    modelCalls: 1,
  },
  cold: {
    httpStatus: 200,
    status: 'answer',
    mode: 'local',
    ms: 3_000,
    ids: ['spotify-python'],
    citations: [{ id: 'spotify-code' }],
    modelCalls: 1,
  },
};
const row = (ms: number, overrides: Partial<GateRow> = {}): GateRow => ({
  suite: 'sentinel',
  locale: 'en',
  route: 'http-local',
  httpStatus: 200,
  status: 'answer',
  resultMode: 'local',
  match: true,
  ms,
  expectedMode: 'local',
  modelCalls: 1,
  requiresModelCall: true,
  ...overrides,
});

describe('selector deadline attestation', () => {
  it('requires exactly 6,000 ms', () => {
    expect(MODEL_GATE.selectorDeadlineMs).toBe(6_000);
    expect(selectorDeadlineBlockers(6_000)).toEqual([]);
  });

  it.each([8_000, 5_999, 6_001, 0])('rejects %s ms for a release', (ms) => {
    expect(selectorDeadlineBlockers(ms).join('\n')).toMatch(
      /selector deadline is .* not the required 6000 ms/,
    );
  });

  it('rejects an unattested deadline', () => {
    expect(selectorDeadlineBlockers(null).join('\n')).toMatch(
      /selector deadline was not attested/,
    );
  });

  it('blocks a receipt whose gateway ran an 8,000 ms deadline', () => {
    const receipt = buildReceipt({
      ...evidence('gate'),
      deadline: { selectorMs: 8_000 },
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/not the required 6000 ms/);
  });

  it('reads the deadline from the gateway environment', () => {
    expect(selectorDeadlineFromEnv('A=1\nASK_SELECTOR_TIMEOUT_MS=8000\n')).toBe(
      8_000,
    );
    // Unset means the gateway's own default.
    expect(selectorDeadlineFromEnv('A=1\n')).toBe(
      MODEL_GATE.selectorDeadlineMs,
    );
    expect(
      selectorDeadlineFromEnv('ASK_SELECTOR_TIMEOUT_MS=soon\n'),
    ).toBeNull();
    expect(selectorDeadlineFromEnv(null)).toBeNull();
  });

  it('the gateway still validates its own setting', () => {
    expect(parseSelectorTimeout(undefined)).toBeUndefined();
    expect(parseSelectorTimeout('6000')).toBe(6_000);
    expect(parseSelectorTimeout('8000')).toBe(8_000);
    expect(() => parseSelectorTimeout('7500')).toThrow(/6000 or 8000/);
  });
});

describe('hard per-call limit', () => {
  const rows = [
    ...Array.from({ length: WARM_CALLS }, () => row(TYPICAL_MS)),
    row(SLOW_CALL_MS),
  ];

  it('is a separate number from p95', () => {
    expect(MODEL_GATE.maxCallMs).toBe(4_000);
  });

  it('fails a 7.5 s call although p95 passes', () => {
    const result = modelGate(rows, COLD_OK);
    expect(result.p95Ms).toBe(TYPICAL_MS);
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toMatch(
      /1\/20 calls took over the hard 4000 ms per-call limit \(slowest 7500 ms\)/,
    );
  });

  it('passes when every call is within the limit', () => {
    expect(modelGate(rows.slice(0, WARM_CALLS), COLD_OK).passed).toBe(true);
  });

  it('counts a call exactly at the limit as within it', () => {
    expect(modelGate([row(MODEL_GATE.maxCallMs)], COLD_OK).passed).toBe(true);
  });
});

describe('the 2 s target', () => {
  it('is met only strictly under 2,000 ms', () => {
    const at = latencyReport({ warmP95Ms: TARGET_WARM_P95_MS, coldMs: 1 });
    const under = latencyReport({
      warmP95Ms: TARGET_WARM_P95_MS - 1,
      coldMs: 1,
    });
    expect(at.meetsTarget).toBe(false);
    expect(under.meetsTarget).toBe(true);
    expect(latencyLines(at)[0]).toMatch(/misses the 2000 ms target/);
  });
});

describe('selector and end-to-end timing records', () => {
  it('records end-to-end max and every timeout, and says selector time is unreported', () => {
    const timings = callTimings([
      row(1_000, { key: 'a' }),
      row(7_500, { key: 'b' }),
      row(6_100, {
        key: 'c',
        httpStatus: null,
        status: 'error',
        resultMode: null,
        match: false,
      }),
      row(6_050, {
        key: 'd',
        httpStatus: 503,
        status: 'error',
        resultMode: null,
        match: false,
      }),
    ]);
    expect(timings.endToEnd).toEqual({
      calls: 4,
      maxMs: 7_500,
      slowestKey: 'b',
    });
    expect(timings.timeouts).toEqual([
      { key: 'c', ms: 6_100, httpStatus: null },
      { key: 'd', ms: 6_050, httpStatus: 503 },
    ]);
    expect(timings.selector).toEqual({
      reported: false,
      note: expect.stringMatching(/does not report selector time/),
    });
  });

  it('has no calls and no maximum for no rows', () => {
    expect(callTimings([]).endToEnd).toEqual({
      calls: 0,
      maxMs: null,
      slowestKey: null,
    });
  });
});

describe('cold path numbers', () => {
  it('reports restart-to-ready, restart-to-answer and first request apart', () => {
    const report = latencyReport({
      warmP95Ms: 1_000,
      coldMs: 3_100,
      restartToReadyMs: 14_000,
      coldRestartToAnswerMs: 17_100,
    });
    expect(report.restartToReadyMs).toBe(14_000);
    expect(report.coldRestartToAnswerMs).toBe(17_100);
    expect(report.coldAfterReadyMs).toBe(3_100);
    const text = latencyLines(report).join('\n');
    expect(text).toMatch(/restart to ready: 14000 ms/);
    expect(text).toMatch(/restart to first answer: 17100 ms/);
    expect(text).toMatch(/first request after ready: 3100 ms/);
  });

  it('treats a cold request over 6 s as a preference, not a failure', () => {
    const slow = {
      ...COLD_OK,
      cold: { ...COLD_OK.cold!, ms: 6_500 },
    };
    expect(coldGate(slow)).toEqual([]);
    expect(coldPreferenceNotes(slow).join('\n')).toMatch(
      /cold request took 6500 ms, over the preferred 6000 ms/,
    );
    expect(coldPreferenceNotes(COLD_OK)).toEqual([]);
  });

  it('still fails a cold request that is wrong', () => {
    const wrong = {
      ...COLD_OK,
      cold: { ...COLD_OK.cold!, mode: 'index' },
    };
    expect(coldGate(wrong).length).toBeGreaterThan(0);
  });
});
