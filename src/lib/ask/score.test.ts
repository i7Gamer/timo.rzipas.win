// The evaluator's scoring: a score table by suite and locale, latency
// percentiles, per-question selector-call counts and thresholds that decide
// the exit code.
import { describe, expect, it } from 'vitest';
import {
  callCounts,
  latencyStats,
  gatewayCalls,
  percentile,
  releaseFailures,
  scoreReport,
  scoreTable,
  suiteResults,
  SCORE_LIMITS,
  thresholdFailures,
  type ReleaseSuite,
  type ScoreRow,
} from '../../../tests/ask/score.ts';
import { RELEASE_SUITES } from '../../../tests/ask/release-suites.ts';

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

const DEV_TOTAL = 120;
const DEV_NEEDED = 108;
const OLD_TOTAL = 88;
const passing = (suite: string, passed: number, total: number) => [
  ...many(passed, { suite }),
  ...many(total - passed, { suite, match: false }),
];

describe('per-suite gates', () => {
  it('fails a failing dev suite even when the pooled rate passes', () => {
    const rows = [
      ...passing('dev', 100, DEV_TOTAL),
      ...passing('old', OLD_TOTAL, OLD_TOTAL),
    ];
    // 188/208 pooled is 90.4%: the pool would have passed.
    expect(188 / rows.length).toBeGreaterThan(SCORE_LIMITS.minPassRate);
    const failures = thresholdFailures(rows);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/suite dev: pass rate 83% \(100\/120\)/);
    expect(scoreReport(rows).exitCode).toBe(1);
  });

  it('passes when every suite meets its own threshold', () => {
    const rows = [
      ...passing('dev', DEV_NEEDED, DEV_TOTAL),
      ...passing('old', OLD_TOTAL, OLD_TOTAL),
    ];
    expect(thresholdFailures(rows)).toEqual([]);
    expect(scoreReport(rows).exitCode).toBe(0);
  });

  it('fails dev one question under 108/120', () => {
    const rows = passing('dev', DEV_NEEDED - 1, DEV_TOTAL);
    expect(thresholdFailures(rows).join()).toMatch(/suite dev/);
  });

  it('fails a failing old suite beside a perfect dev suite', () => {
    const rows = [
      ...passing('dev', DEV_TOTAL, DEV_TOTAL),
      ...passing('old', 70, OLD_TOTAL),
    ];
    expect(thresholdFailures(rows).join()).toMatch(/suite old/);
  });

  it('reports every suite with its own pass or fail', () => {
    const rows = [
      ...passing('dev', 100, DEV_TOTAL),
      ...passing('old', OLD_TOTAL, OLD_TOTAL),
    ];
    expect(suiteResults(rows)).toEqual([
      { suite: 'dev', total: 120, passed: 100, needed: 108, ok: false },
      { suite: 'old', total: 88, passed: 88, needed: 80, ok: true },
    ]);
    const lines = scoreReport(rows).lines.join('\n');
    expect(lines).toMatch(/suite dev: 100\/120 \(need 108\) FAILED/);
    expect(lines).toMatch(/suite old: 88\/88 \(need 80\) passed/);
  });
});

describe('gateway counts: an absent split is zero only without a call', () => {
  const SEL = 'x-ask-selector-calls';
  const RANK = 'x-ask-ranker-calls';
  const ALL = 'x-ask-model-calls';

  it.each([
    ['no headers at all (early fallback)', {}],
    ['an explicit combined zero without the split', { [ALL]: '0' }],
    ['all three explicit zeros', { [ALL]: '0', [SEL]: '0', [RANK]: '0' }],
  ])('reads %s as a legitimate zero-call row', (_name, headers) => {
    expect(gatewayCalls(headers)).toMatchObject({ selector: 0, ranker: 0 });
  });

  it('reads the combined count and keeps a missing one apart from zero', () => {
    expect(gatewayCalls({ [ALL]: '2', [SEL]: '1', [RANK]: '1' }).combined).toBe(
      2,
    );
    expect(gatewayCalls({}).combined).toBeNull();
    expect(gatewayCalls({ [ALL]: '0' }).combined).toBe(0);
  });

  it('treats a missing ranker count after a positive call as unreported', () => {
    expect(gatewayCalls({ [ALL]: '1', [SEL]: '1' })).toEqual({
      combined: 1,
      selector: 1,
      ranker: null,
    });
  });

  it('treats a missing selector count after a positive call as unreported', () => {
    expect(gatewayCalls({ [ALL]: '1', [RANK]: '1' })).toEqual({
      combined: 1,
      selector: null,
      ranker: 1,
    });
  });

  it('treats both missing splits after a positive call as unreported', () => {
    expect(gatewayCalls({ [ALL]: '3' })).toMatchObject({
      selector: null,
      ranker: null,
    });
  });

  it('treats a malformed combined count as making an absent split unknown', () => {
    expect(gatewayCalls({ [ALL]: 'x', [SEL]: '1' })).toEqual({
      combined: null,
      selector: 1,
      ranker: null,
    });
  });

  it.each(['x', '-1', '1.5', ''])('keeps malformed %j unreported', (value) => {
    expect(
      gatewayCalls({ [ALL]: value, [SEL]: '0', [RANK]: '0' }).combined,
    ).toBeNull();
    expect(
      gatewayCalls({ [ALL]: '1', [SEL]: value, [RANK]: '0' }).selector,
    ).toBeNull();
  });

  it('fails a release row the split cannot explain, whatever the other count', () => {
    const EXPECTED: ReleaseSuite[] = [{ suite: 'a', size: 1, keys: ['q'] }];
    const fromHeaders = (headers: Record<string, string>) => {
      const counts = gatewayCalls(headers);
      return [
        row({
          suite: 'a',
          question: 'q',
          selectorCalls: counts.selector,
          rankerCalls: counts.ranker,
          modelCalls: counts.combined,
        }),
      ];
    };
    // One split missing, the other equal to the combined count.
    expect(
      releaseFailures(fromHeaders({ [ALL]: '1', [SEL]: '1' }), EXPECTED),
    ).toEqual(
      expect.arrayContaining([
        '1 question(s) with unreported or malformed ranker calls',
      ]),
    );
    expect(
      releaseFailures(fromHeaders({ [ALL]: '1', [RANK]: '1' }), EXPECTED),
    ).toEqual(
      expect.arrayContaining([
        '1 question(s) with unreported or malformed selector calls',
      ]),
    );
    // Mismatched sum and a complete honest row.
    expect(
      releaseFailures(
        fromHeaders({ [ALL]: '3', [SEL]: '1', [RANK]: '1' }),
        EXPECTED,
      ),
    ).toEqual([
      expect.stringMatching(/^1 question\(s\) whose combined model-call count/),
    ]);
    expect(
      releaseFailures(
        fromHeaders({ [ALL]: '2', [SEL]: '1', [RANK]: '1' }),
        EXPECTED,
      ),
    ).toEqual([]);
    // A legitimate zero-call row is fine alongside a timed one in a full run.
    expect(releaseFailures(fromHeaders({ [ALL]: '0' }), EXPECTED)).toEqual([
      'no latency samples: no question called the selector',
    ]);
  });
});

describe('selector calls from the gateway headers', () => {
  it('counts zero for an abstention that reached no model', () => {
    expect(gatewayCalls({})).toMatchObject({ selector: 0, ranker: 0 });
    expect(
      gatewayCalls({
        'x-ask-selector-calls': '0',
        'x-ask-ranker-calls': '0',
      }),
    ).toMatchObject({ selector: 0, ranker: 0 });
  });

  it('counts the attempt of a selector that then failed', () => {
    expect(gatewayCalls({ 'x-ask-selector-calls': '1' }).selector).toBe(1);
  });

  it('keeps ranker calls apart from selector calls', () => {
    expect(
      gatewayCalls({ 'x-ask-selector-calls': '0', 'x-ask-ranker-calls': '2' }),
    ).toMatchObject({ selector: 0, ranker: 2 });
    const rows = [row({ selectorCalls: 0, rankerCalls: 2 })];
    expect(thresholdFailures(rows)).toEqual([]);
    expect(callCounts(rows).selector).toEqual({ 0: 1 });
  });

  it('reads a repeated header by its first value', () => {
    expect(gatewayCalls({ 'x-ask-selector-calls': ['1', '2'] }).selector).toBe(
      1,
    );
  });

  it.each(['x', '-1', '1.5', '', ' '])(
    'treats %j as unreported, never as zero',
    (value) => {
      expect(
        gatewayCalls({ 'x-ask-selector-calls': value }).selector,
      ).toBeNull();
      expect(gatewayCalls({ 'x-ask-ranker-calls': value }).ranker).toBeNull();
    },
  );
});

describe('release mode', () => {
  const EXPECTED: ReleaseSuite[] = [
    { suite: 'dev', size: 3, keys: ['d1', 'd2', 'd3'] },
    { suite: 'old', size: 2, keys: ['q one', 'q two'] },
  ];
  // A gateway row: the combined count is the sum of the split unless given.
  const counted = (over: Partial<ScoreRow>): ScoreRow => {
    const next = row(over);
    return {
      ...next,
      modelCalls:
        'modelCalls' in over
          ? over.modelCalls
          : (next.selectorCalls ?? 0) + (next.rankerCalls ?? 0),
    };
  };
  const dev = (ids: string[], over: Partial<ScoreRow> = {}) =>
    ids.map((id) => counted({ suite: 'dev', id, question: id + '?', ...over }));
  const old = (questions: string[], over: Partial<ScoreRow> = {}) =>
    questions.map((question) => counted({ suite: 'old', question, ...over }));
  const OLD = ['q one', 'q two'];
  const complete = () => [...dev(['d1', 'd2', 'd3']), ...old(OLD)];

  it('passes one honest complete run and certifies it', () => {
    expect(releaseFailures(complete(), EXPECTED)).toEqual([]);
    const report = scoreReport(complete(), { release: EXPECTED });
    expect(report.exitCode).toBe(0);
    expect(report.certified).toBe(true);
    expect(report.lines.at(-1)).toBe('RELEASE thresholds passed');
  });

  it('fails a missing dev set although the old set passes', () => {
    const rows = old(OLD);
    expect(thresholdFailures(rows)).toEqual([]);
    expect(releaseFailures(rows, EXPECTED)).toContain(
      'suite dev is missing (expected 3 questions)',
    );
    const report = scoreReport(rows, { release: EXPECTED });
    expect(report.exitCode).toBe(1);
    expect(report.certified).toBe(false);
    expect(report.lines.join('\n')).not.toMatch(/thresholds passed/);
  });

  it('fails a run without any question', () => {
    expect(releaseFailures([], EXPECTED)).toEqual(
      expect.arrayContaining([
        'suite dev is missing (expected 3 questions)',
        'suite old is missing (expected 2 questions)',
      ]),
    );
  });

  it('fails a trimmed dev set that passes 1/1', () => {
    const rows = [...dev(['d1']), ...old(OLD)];
    expect(thresholdFailures(rows)).toEqual([]);
    const failures = releaseFailures(rows, EXPECTED);
    expect(failures).toContain('suite dev has 1 questions, expected 3');
    expect(failures).toContain('suite dev lacks question d2 | d3');
    expect(scoreReport(rows, { release: EXPECTED }).exitCode).toBe(1);
  });

  it('fails an extra question in a suite and an unexpected suite', () => {
    const rows = [
      ...complete(),
      ...dev(['d4']),
      row({ suite: 'routing', question: 'r' }),
    ];
    const failures = releaseFailures(rows, EXPECTED);
    expect(failures).toContain('suite dev has 4 questions, expected 3');
    expect(failures).toContain('suite dev has unexpected question d4');
    expect(failures).toContain('unexpected suite routing');
  });

  it('fails a duplicate id even when the count still fits', () => {
    const failures = releaseFailures(
      [...dev(['d1', 'd2', 'd2']), ...old(OLD)],
      EXPECTED,
    );
    expect(failures).toContain('suite dev repeats question d2');
    expect(failures).toContain('suite dev lacks question d3');
  });

  it('keys a row without an id by its question text', () => {
    const failures = releaseFailures(
      [...dev(['d1', 'd2', 'd3']), ...old(['q one', 'q one'])],
      EXPECTED,
    );
    expect(failures).toContain('suite old repeats question q one');
    expect(failures).toContain('suite old lacks question q two');
  });

  it('fails unreported selector calls and names the count', () => {
    const rows = [
      ...dev(['d1', 'd2'], { selectorCalls: null }),
      ...dev(['d3']),
      ...old(OLD),
    ];
    expect(releaseFailures(rows, EXPECTED)).toContain(
      '2 question(s) with unreported or malformed selector calls',
    );
  });

  it.each([-1, 1.5, Number.NaN])('fails malformed telemetry %j', (value) => {
    expect(
      releaseFailures(
        [...dev(['d1', 'd2', 'd3'], { selectorCalls: value }), ...old(OLD)],
        EXPECTED,
      ),
    ).toContain('3 question(s) with unreported or malformed selector calls');
    expect(
      releaseFailures(
        [...dev(['d1', 'd2', 'd3'], { rankerCalls: value }), ...old(OLD)],
        EXPECTED,
      ),
    ).toContain('3 question(s) with unreported or malformed ranker calls');
  });

  it('fails unreported ranker calls', () => {
    expect(
      releaseFailures(
        [...dev(['d1', 'd2', 'd3'], { rankerCalls: null }), ...old(OLD)],
        EXPECTED,
      ),
    ).toContain('3 question(s) with unreported or malformed ranker calls');
  });

  it.each([-5, Number.NaN, Number.POSITIVE_INFINITY])(
    'fails a malformed duration %j',
    (ms) => {
      const rows = [...dev(['d1', 'd2'], { ms }), ...dev(['d3']), ...old(OLD)];
      expect(releaseFailures(rows, EXPECTED)).toContain(
        '2 question(s) with a missing or malformed duration',
      );
    },
  );

  it('fails when no question called the selector, so no latency exists', () => {
    const rows = [
      ...dev(['d1', 'd2', 'd3'], { selectorCalls: 0 }),
      ...old(OLD, { selectorCalls: 0 }),
    ];
    expect(releaseFailures(rows, EXPECTED)).toEqual([
      'no latency samples: no question called the selector',
    ]);
  });

  it('passes a legitimate zero-selector-call row beside timed ones', () => {
    const rows = [
      ...dev(['d1'], { selectorCalls: 0, rankerCalls: 0 }),
      ...dev(['d2', 'd3']),
      ...old(OLD),
    ];
    expect(releaseFailures(rows, EXPECTED)).toEqual([]);
    expect(scoreReport(rows, { release: EXPECTED }).exitCode).toBe(0);
  });

  it.each([undefined, null, -1, 1.5, Number.NaN])(
    'fails a missing or malformed combined count %j',
    (modelCalls) => {
      const rows = [...dev(['d1', 'd2', 'd3'], { modelCalls }), ...old(OLD)];
      expect(releaseFailures(rows, EXPECTED)).toContain(
        '3 question(s) with an unreported or malformed combined model-call count',
      );
    },
  );

  it('fails a combined count the split does not add up to', () => {
    const rows = [
      ...dev(['d1'], { selectorCalls: 1, rankerCalls: 0, modelCalls: 2 }),
      ...dev(['d2'], { selectorCalls: 0, rankerCalls: 0, modelCalls: 1 }),
      ...dev(['d3']),
      ...old(OLD),
    ];
    expect(releaseFailures(rows, EXPECTED)).toEqual([
      '2 question(s) whose combined model-call count does not match the selector and ranker split: d1? | d2?',
    ]);
  });

  describe('a 208-row run that hides slow selector attempts', () => {
    const [FAST_MS, SLOW_MS] = [25, 3_500];
    const SLOW_ATTEMPTS = 9;
    const run = (hideSplit: boolean) => {
      const keys = RELEASE_SUITES.flatMap(({ suite, keys }) =>
        keys.map((key) => ({ suite, key })),
      );
      return keys.map(({ suite, key }, index) => {
        const attempt = index < SLOW_ATTEMPTS + 1;
        const ms = !attempt ? 0 : index === 0 ? FAST_MS : SLOW_MS;
        const hidden = hideSplit && attempt && index > 0;
        return counted({
          suite,
          ...(suite === 'dev-questions' || suite === 'held-out'
            ? { id: key, question: key + '?' }
            : { question: key }),
          ms,
          selectorCalls: attempt && !hidden ? 1 : 0,
          rankerCalls: 0,
          modelCalls: attempt ? 1 : 0,
        });
      });
    };

    it('has the real release shape', () => {
      expect(run(false)).toHaveLength(208);
    });

    it('fails on its p95 when the headers are complete', () => {
      expect(releaseFailures(run(false), RELEASE_SUITES)).toEqual([]);
      expect(thresholdFailures(run(false))).toEqual([
        'warm p95 3500 ms is over the 2000 ms limit',
      ]);
    });

    it('fails when the selector split of the slow rows is missing', () => {
      const rows = run(true);
      expect(thresholdFailures(rows)).toEqual([]);
      expect(latencyStats(rows)?.p95).toBe(FAST_MS);
      expect(releaseFailures(rows, RELEASE_SUITES)).toEqual([
        expect.stringMatching(
          /^9 question\(s\) whose combined model-call count does not match/,
        ),
      ]);
      expect(scoreReport(rows, { release: RELEASE_SUITES }).certified).toBe(
        false,
      );
    });
  });

  it('passes an honest explicit zero-call row (local or early fallback)', () => {
    const rows = [
      ...dev(['d1'], { selectorCalls: 0, rankerCalls: 0, modelCalls: 0 }),
      ...dev(['d2', 'd3']),
      ...old(OLD),
    ];
    expect(releaseFailures(rows, EXPECTED)).toEqual([]);
  });

  it('still applies the pass-rate threshold', () => {
    const rows = [...dev(['d1', 'd2', 'd3'], { match: false }), ...old(OLD)];
    const report = scoreReport(rows, { release: EXPECTED });
    expect(report.exitCode).toBe(1);
    expect(report.certified).toBe(false);
    expect(report.lines).toContain('RELEASE FAILED');
  });
});

describe('diagnostic runs', () => {
  it('never print "thresholds passed" and say they do not certify', () => {
    const report = scoreReport(many(10));
    expect(report.exitCode).toBe(0);
    expect(report.certified).toBe(false);
    expect(report.lines.join('\n')).not.toMatch(/thresholds passed/);
    expect(report.lines.at(-1)).toBe(
      'DIAGNOSTIC run, not a release certification (thresholds met)',
    );
  });

  it('label a failing subset as diagnostic too', () => {
    const report = scoreReport(many(10, { match: false }));
    expect(report.exitCode).toBe(1);
    expect(report.lines).toContain(
      'DIAGNOSTIC run, not a release certification (thresholds FAILED)',
    );
  });
});
