// The evaluator's scoring: a score table by suite and locale, latency
// percentiles, per-question selector-call counts and thresholds that decide
// the exit code.
import { describe, expect, it } from 'vitest';
import {
  callCounts,
  latencyStats,
  percentile,
  scoreReport,
  scoreTable,
  SCORE_LIMITS,
  thresholdFailures,
  type ScoreRow,
} from '../../../tests/ask/score.ts';

const row = (over: Partial<ScoreRow> = {}): ScoreRow => ({
  suite: 'original',
  locale: 'en',
  question: 'Which project used Flask?',
  match: true,
  ms: 1_000,
  selectorCalls: 1,
  rankerCalls: 1,
  ...over,
});
const many = (count: number, over: Partial<ScoreRow> = {}) =>
  Array.from({ length: count }, () => row(over));

describe('percentile', () => {
  it('is the nearest rank', () => {
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(100);
  });
  it('does not need sorted input', () => {
    expect(percentile([30, 10, 20], 0.5)).toBe(20);
  });
  it('is null without values', () => {
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe('scoreTable', () => {
  it('counts passes by suite and locale, sorted', () => {
    const table = scoreTable([
      row({ suite: 'held-out', locale: 'de' }),
      row({ suite: 'held-out', locale: 'de', match: false }),
      row({ suite: 'held-out', locale: 'en' }),
      row({ suite: 'original', locale: 'en' }),
    ]);
    expect(table).toEqual([
      { suite: 'held-out', locale: 'de', total: 2, passed: 1, rate: 0.5 },
      { suite: 'held-out', locale: 'en', total: 1, passed: 1, rate: 1 },
      { suite: 'original', locale: 'en', total: 1, passed: 1, rate: 1 },
    ]);
  });
  it('is empty for no rows', () => {
    expect(scoreTable([])).toEqual([]);
  });
});

describe('latencyStats', () => {
  it('measures only questions that called the selector', () => {
    const stats = latencyStats([
      row({ ms: 10, selectorCalls: 0 }),
      row({ ms: 1_000 }),
      row({ ms: 3_000 }),
    ]);
    expect(stats).toEqual({ samples: 2, p50: 1_000, p95: 3_000, max: 3_000 });
  });
  it('ignores questions whose call count is unreported', () => {
    expect(latencyStats([row({ selectorCalls: null })])).toBeNull();
  });
  it('is null without a selector call', () => {
    expect(latencyStats([row({ selectorCalls: 0 })])).toBeNull();
  });
});

describe('callCounts', () => {
  it('counts questions by selector calls and ranker calls apart', () => {
    expect(
      callCounts([
        row({ selectorCalls: 0, rankerCalls: 1 }),
        row({ selectorCalls: 1, rankerCalls: 2 }),
        row({ selectorCalls: 1, rankerCalls: 0 }),
        row({ selectorCalls: 2, rankerCalls: 1 }),
        row({ selectorCalls: null, rankerCalls: 0 }),
      ]),
    ).toEqual({
      selector: { 0: 1, 1: 2, 2: 1 },
      unreported: 1,
      rankerCalls: 4,
    });
  });
});

describe('thresholdFailures', () => {
  it('passes a clean run', () => {
    expect(thresholdFailures(many(10))).toEqual([]);
  });

  it('fails an empty run', () => {
    expect(thresholdFailures([])).toEqual(['no question ran']);
  });

  it('passes exactly at the pass-rate limit and fails under it', () => {
    const at = [...many(9), row({ match: false })];
    expect(thresholdFailures(at)).toEqual([]);
    const under = [...many(8), ...many(2, { match: false })];
    expect(thresholdFailures(under).join()).toMatch(/pass rate 80%/);
  });

  it('fails a warm p95 over the limit, not one at it', () => {
    const at = many(20, { ms: SCORE_LIMITS.warmP95Ms });
    expect(thresholdFailures(at)).toEqual([]);
    const over = many(20, { ms: SCORE_LIMITS.warmP95Ms + 1 });
    expect(thresholdFailures(over).join()).toMatch(/warm p95/);
  });

  it('fails any call over the hard per-call limit', () => {
    const slow = [...many(19), row({ ms: SCORE_LIMITS.maxCallMs + 1 })];
    expect(thresholdFailures(slow).join()).toMatch(/1 call.*over/);
    const ok = [...many(19), row({ ms: SCORE_LIMITS.maxCallMs })];
    expect(thresholdFailures(ok).join()).not.toMatch(/over the/);
  });

  it('fails a question with more than one selector call, and names it', () => {
    const failures = thresholdFailures([
      ...many(19),
      row({ question: 'Doubled?', selectorCalls: 2 }),
    ]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/selector call limit.*Doubled\?/);
  });

  it('does not count ranker calls against the selector limit', () => {
    expect(thresholdFailures(many(10, { rankerCalls: 5 }))).toEqual([]);
  });

  it('does not fail on unreported selector calls', () => {
    expect(thresholdFailures(many(10, { selectorCalls: null }))).toEqual([]);
  });
});

describe('scoreReport', () => {
  it('exits 0 on a clean run and prints the table, latency and calls', () => {
    const report = scoreReport(many(10));
    expect(report.exitCode).toBe(0);
    expect(report.failures).toEqual([]);
    expect(report.lines.join('\n')).toMatch(/p50 1000 ms.*p95 1000 ms.*max/);
    expect(report.lines.join('\n')).toMatch(/selector calls per question/);
  });
  it('exits 1 with every failure listed', () => {
    const report = scoreReport([
      ...many(8, { match: false }),
      ...many(2, { selectorCalls: 2 }),
    ]);
    expect(report.exitCode).toBe(1);
    expect(report.failures.length).toBeGreaterThanOrEqual(2);
    expect(report.lines.join('\n')).toMatch(/FAILED/);
  });
  it('says latency was not measured when no call was timed', () => {
    expect(scoreReport(many(10, { selectorCalls: 0 })).lines.join()).toMatch(
      /latency: not measured/,
    );
  });
});
