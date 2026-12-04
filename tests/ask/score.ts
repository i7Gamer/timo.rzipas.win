// The evaluator's scoring: a score table by suite and locale, latency
// percentiles, per-question selector-call counts and the thresholds that
// decide the exit code. Pure: no I/O, so every rule is unit tested.

/** What a release of the chat has to meet; the README checklist cites these. */
export const SCORE_LIMITS = {
  /** Share of questions that must match their expectation. */
  minPassRate: 0.9,
  /** Warm p95 of questions that called the selector. */
  warmP95Ms: 2_000,
  /** No single question may take longer than this. */
  maxCallMs: 6_000,
  /** A question may call the selector at most this often. */
  maxSelectorCalls: 1,
} as const;

const P50 = 0.5;
const P95 = 0.95;
const PERCENT = 100;
const NAMED_QUESTIONS = 3;

export interface ScoreRow {
  suite: string;
  locale: string;
  question: string;
  match: boolean;
  ms: number;
  /** Selector (model) calls for the question; null when not reported. */
  selectorCalls: number | null;
  /** Ranker calls, counted apart from the selector's. */
  rankerCalls: number;
}

/** Nearest-rank percentile; null without values. */
export function percentile(values: readonly number[], share: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * share) - 1];
}

/** Passed questions by suite and locale, sorted by suite then locale. */
export function scoreTable(rows: readonly ScoreRow[]) {
  const groups = new Map<string, ScoreRow[]>();
  for (const next of rows) {
    const key = `${next.suite}\u0000${next.locale}`;
    groups.set(key, [...(groups.get(key) ?? []), next]);
  }
  return [...groups.values()]
    .map((group) => {
      const passed = group.filter(({ match }) => match).length;
      return {
        suite: group[0].suite,
        locale: group[0].locale,
        total: group.length,
        passed,
        rate: passed / group.length,
      };
    })
    .sort(
      (a, b) =>
        a.suite.localeCompare(b.suite) || a.locale.localeCompare(b.locale),
    );
}

const calledSelector = ({ selectorCalls }: ScoreRow) =>
  selectorCalls !== null && selectorCalls > 0;

/**
 * p50, p95 and max over the questions that really called the selector, so a
 * question answered without the model cannot improve them. Null without any.
 */
export function latencyStats(rows: readonly ScoreRow[]) {
  const times = rows.filter(calledSelector).map(({ ms }) => ms);
  if (!times.length) return null;
  return {
    samples: times.length,
    p50: percentile(times, P50)!,
    p95: percentile(times, P95)!,
    max: Math.max(...times),
  };
}

/** Questions by their selector-call count; ranker calls are summed apart. */
export function callCounts(rows: readonly ScoreRow[]) {
  const selector: Record<number, number> = {};
  let unreported = 0;
  for (const { selectorCalls } of rows) {
    if (selectorCalls === null) unreported += 1;
    else selector[selectorCalls] = (selector[selectorCalls] ?? 0) + 1;
  }
  return {
    selector,
    unreported,
    rankerCalls: rows.reduce((sum, { rankerCalls }) => sum + rankerCalls, 0),
  };
}

/** Passed questions per suite against that suite's own required count. */
export function suiteResults(
  rows: readonly ScoreRow[],
  limits: Pick<typeof SCORE_LIMITS, 'minPassRate'> = SCORE_LIMITS,
) {
  const suites = new Map<string, ScoreRow[]>();
  for (const next of rows)
    suites.set(next.suite, [...(suites.get(next.suite) ?? []), next]);
  const percentLimit = Math.round(limits.minPassRate * PERCENT);
  return [...suites.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([suite, group]) => {
      const passed = group.filter(({ match }) => match).length;
      const needed = Math.ceil((group.length * percentLimit) / PERCENT);
      return {
        suite,
        total: group.length,
        passed,
        needed,
        ok: passed >= needed,
      };
    });
}

/** A count header's value: absent means no call was made; junk is unknown. */
function headerCount(value: string | string[] | undefined) {
  if (value === undefined) return 0;
  const text = Array.isArray(value) ? value[0] : value;
  return /^[0-9]+$/.test(text ?? '') ? Number(text) : null;
}

export const SELECTOR_CALLS_FIELD = 'x-ask-selector-calls';
export const RANKER_CALLS_FIELD = 'x-ask-ranker-calls';

/**
 * The gateway's own count of selector dispatch attempts (failed ones too) and
 * ranker calls, from its response headers. The gateway sets them only when a
 * call is made, so an absent header is zero; a malformed one is unreported.
 */
export function gatewayCalls(
  headers: Record<string, string | string[] | undefined>,
) {
  return {
    selector: headerCount(headers[SELECTOR_CALLS_FIELD]),
    ranker: headerCount(headers[RANKER_CALLS_FIELD]),
  };
}

const percent = (share: number) => `${Math.round(share * PERCENT)}%`;

/** Every threshold the run misses; empty when it passes. */
export function thresholdFailures(
  rows: readonly ScoreRow[],
  limits: typeof SCORE_LIMITS = SCORE_LIMITS,
) {
  if (!rows.length) return ['no question ran'];
  const failures: string[] = [];
  // Every suite in the run is required and passes on its own: a pooled rate
  // would let a strong suite hide a failing one.
  for (const result of suiteResults(rows, limits))
    if (!result.ok)
      failures.push(
        `suite ${result.suite}: pass rate ${percent(result.passed / result.total)} (${result.passed}/${result.total}) is under the ${percent(limits.minPassRate)} limit (need ${result.needed})`,
      );
  const stats = latencyStats(rows);
  if (stats && stats.p95 > limits.warmP95Ms)
    failures.push(
      `warm p95 ${stats.p95} ms is over the ${limits.warmP95Ms} ms limit`,
    );
  const slow = rows.filter(({ ms }) => ms > limits.maxCallMs);
  if (slow.length)
    failures.push(
      `${slow.length} call(s) took over the ${limits.maxCallMs} ms per-call limit`,
    );
  const doubled = rows.filter(
    ({ selectorCalls }) =>
      selectorCalls !== null && selectorCalls > limits.maxSelectorCalls,
  );
  if (doubled.length) {
    const named = doubled
      .slice(0, NAMED_QUESTIONS)
      .map(({ question }) => question)
      .join(' | ');
    failures.push(
      `${doubled.length} question(s) over the selector call limit of ${limits.maxSelectorCalls}: ${named}`,
    );
  }
  return failures;
}

/** The printed summary and the exit code of a scored run. */
export function scoreReport(rows: readonly ScoreRow[]) {
  const failures = thresholdFailures(rows);
  const stats = latencyStats(rows);
  const counts = callCounts(rows);
  const histogram = Object.entries(counts.selector)
    .map(([calls, questions]) => `${calls}: ${questions}`)
    .join(', ');
  const lines = [
    stats
      ? `latency: p50 ${stats.p50} ms, p95 ${stats.p95} ms, max ${stats.max} ms (${stats.samples} questions with a selector call)`
      : 'latency: not measured (no question reported a selector call)',
    `selector calls per question (calls: questions): ${histogram || 'none'}` +
      (counts.unreported ? `; ${counts.unreported} unreported` : ''),
    `ranker calls: ${counts.rankerCalls}`,
    ...suiteResults(rows).map(
      (result) =>
        `suite ${result.suite}: ${result.passed}/${result.total} (need ${result.needed}) ${result.ok ? 'passed' : 'FAILED'}`,
    ),
    failures.length ? 'thresholds FAILED' : 'thresholds passed',
    ...failures.map((failure) => ' - ' + failure),
  ];
  return { failures, lines, exitCode: failures.length ? 1 : 0 };
}
