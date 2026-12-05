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
  /** The fixture id; rows of sets without ids are keyed by their question. */
  id?: string;
  locale: string;
  question: string;
  match: boolean;
  ms: number;
  /** Selector (model) calls for the question; null when not reported. */
  selectorCalls: number | null;
  /** Ranker calls, counted apart from the selector's; null when not reported. */
  rankerCalls: number | null;
  /** The gateway's combined model-call count; must equal selector + ranker. */
  modelCalls?: number | null;
}

/** A suite a release has to run, with the question keys it must contain. */
export interface ReleaseSuite {
  suite: string;
  size: number;
  /** Each question's id, or its text where the set has no ids. */
  keys: readonly string[];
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
    rankerCalls: rows.reduce(
      (sum, { rankerCalls }) => sum + (rankerCalls ?? 0),
      0,
    ),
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

/** A count header's value: a number, undefined when absent, null when junk. */
function headerCount(value: string | string[] | undefined) {
  if (value === undefined) return undefined;
  const text = Array.isArray(value) ? value[0] : value;
  return /^[0-9]+$/.test(text ?? '') ? Number(text) : null;
}

export const MODEL_CALLS_FIELD = 'x-ask-model-calls';
export const SELECTOR_CALLS_FIELD = 'x-ask-selector-calls';
export const RANKER_CALLS_FIELD = 'x-ask-ranker-calls';

/**
 * The gateway's own counts from its response headers: the combined model
 * calls, the selector dispatch attempts (failed ones too) and the ranker
 * calls. A missing split count is zero only for the no-call shape (no combined
 * header, or a combined zero); after a positive or malformed combined count
 * the gateway always sends both splits, so a missing one is unreported (null),
 * as is any malformed value.
 */
export function gatewayCalls(
  headers: Record<string, string | string[] | undefined>,
) {
  const combined = headerCount(headers[MODEL_CALLS_FIELD]);
  const noCall = combined === undefined || combined === 0;
  const split = (field: string) => {
    const count = headerCount(headers[field]);
    return count === undefined ? (noCall ? 0 : null) : count;
  };
  return {
    combined: combined === undefined ? null : combined,
    selector: split(SELECTOR_CALLS_FIELD),
    ranker: split(RANKER_CALLS_FIELD),
  };
}

function verdict(ok: boolean, release: boolean) {
  if (release) return ok ? 'RELEASE thresholds passed' : 'RELEASE FAILED';
  return `DIAGNOSTIC run, not a release certification (thresholds ${ok ? 'met' : 'FAILED'})`;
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

const rowKey = ({ id, question }: ScoreRow) => id ?? question;
const isCount = (value: number | null) =>
  value !== null && Number.isInteger(value) && value >= 0;
const isDuration = (ms: number) => Number.isFinite(ms) && ms >= 0;
const listed = (keys: readonly string[]) =>
  keys.slice(0, NAMED_QUESTIONS).join(' | ') +
  (keys.length > NAMED_QUESTIONS ? ' | ...' : '');

/** Per suite: the exact pinned question set must have run, once each. */
function suiteCoverageFailures(
  rows: readonly ScoreRow[],
  expected: readonly ReleaseSuite[],
) {
  const failures: string[] = [];
  const known = new Set(expected.map(({ suite }) => suite));
  for (const suite of new Set(rows.map((next) => next.suite)))
    if (!known.has(suite)) failures.push(`unexpected suite ${suite}`);
  for (const { suite, size, keys } of expected) {
    const group = rows.filter((next) => next.suite === suite);
    if (!group.length) {
      failures.push(`suite ${suite} is missing (expected ${size} questions)`);
      continue;
    }
    if (group.length !== size)
      failures.push(
        `suite ${suite} has ${group.length} questions, expected ${size}`,
      );
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const next of group) {
      const key = rowKey(next);
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    const wanted = new Set(keys);
    const lacking = keys.filter((key) => !seen.has(key));
    const unexpectedKeys = [...seen].filter((key) => !wanted.has(key));
    if (repeated.size)
      failures.push(`suite ${suite} repeats question ${listed([...repeated])}`);
    if (lacking.length)
      failures.push(`suite ${suite} lacks question ${listed(lacking)}`);
    if (unexpectedKeys.length)
      failures.push(
        `suite ${suite} has unexpected question ${listed(unexpectedKeys)}`,
      );
  }
  return failures;
}

/**
 * What a certifying run adds to the thresholds: exactly the pinned suites with
 * every question once, and complete measurements. A zero selector-call row is
 * fine (local answers), but a run must have timed at least one selector call.
 */
export function releaseFailures(
  rows: readonly ScoreRow[],
  expected: readonly ReleaseSuite[],
) {
  const failures = suiteCoverageFailures(rows, expected);
  const badSelector = rows.filter(
    ({ selectorCalls }) => !isCount(selectorCalls),
  );
  const badRanker = rows.filter(({ rankerCalls }) => !isCount(rankerCalls));
  const badCombined = rows.filter(
    ({ modelCalls }) => modelCalls === undefined || !isCount(modelCalls),
  );
  const unreconciled = rows.filter(
    (next) =>
      isCount(next.modelCalls ?? null) &&
      isCount(next.selectorCalls) &&
      isCount(next.rankerCalls) &&
      next.modelCalls !== next.selectorCalls! + next.rankerCalls!,
  );
  const badTime = rows.filter(({ ms }) => !isDuration(ms));
  if (badSelector.length)
    failures.push(
      `${badSelector.length} question(s) with unreported or malformed selector calls`,
    );
  if (badRanker.length)
    failures.push(
      `${badRanker.length} question(s) with unreported or malformed ranker calls`,
    );
  if (badCombined.length)
    failures.push(
      `${badCombined.length} question(s) with an unreported or malformed combined model-call count`,
    );
  if (unreconciled.length)
    failures.push(
      `${unreconciled.length} question(s) whose combined model-call count does not match the selector and ranker split: ${listed(unreconciled.map((next) => next.question))}`,
    );
  if (badTime.length)
    failures.push(
      `${badTime.length} question(s) with a missing or malformed duration`,
    );
  if (rows.length && !latencyStats(rows))
    failures.push('no latency samples: no question called the selector');
  return failures;
}

/**
 * The printed summary and the exit code of a scored run. Only a release run
 * (the pinned suites in full) can certify; any other run is a diagnostic.
 */
export function scoreReport(
  rows: readonly ScoreRow[],
  options: { release?: readonly ReleaseSuite[] } = {},
) {
  const failures = [
    ...thresholdFailures(rows),
    ...(options.release ? releaseFailures(rows, options.release) : []),
  ];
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
    verdict(failures.length === 0, Boolean(options.release)),
    ...failures.map((failure) => ' - ' + failure),
  ];
  return {
    failures,
    lines,
    exitCode: failures.length ? 1 : 0,
    certified: Boolean(options.release) && failures.length === 0,
  };
}
