// Pure scoring: one sample per request, grouped by locale.
import { SELECTOR_TIMEOUT_MS } from './config.ts';

export type Outcome = 'validated' | 'invalid' | 'timeout' | 'error';
export type BenchLocale = 'en' | 'de';

export interface Sample {
  id: string;
  locale: BenchLocale;
  ms: number;
  outcome: Outcome;
  correct: boolean;
  unsupported: boolean;
}

export interface Expectation {
  status: string;
  acceptableIds: readonly (readonly string[])[];
}

export interface GroupStats {
  n: number;
  validated: number;
  invalid: number;
  timeouts: number;
  errors: number;
  correct: number;
  accuracy: number | null;
  unsupported: number;
  /** Validated answers over all attempts; null without attempts. */
  completionRate: number | null;
  /** Over validated answers only (diagnosis; fast failures flatter it). */
  medianMs: number | null;
  p95Ms: number | null;
  /**
   * Over every attempt, a failed one charged at least the deadline, so a fast
   * error never improves the latency being compared.
   */
  allAttemptP95Ms: number | null;
}

const MEDIAN = 0.5;
const P95 = 0.95;

/** Nearest-rank percentile; null without values. */
export function percentile(values: readonly number[], p: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);

/** A request the gateway deadline cut off, or any other failure. */
export function outcomeOfError(error: unknown): 'timeout' | 'error' {
  const name = (error as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && TIMEOUT_NAMES.has(name)
    ? 'timeout'
    : 'error';
}

/**
 * Scores a validated gateway answer. Correct follows the evaluator: right
 * status and exactly one of the acceptable id sets. Unsupported is a selected
 * fact outside every acceptable set, or any fact where unknown is expected.
 */
export function classifyAnswer(
  expected: Expectation,
  result: { status: string; claims: readonly { id: string }[] } | null,
) {
  if (!result) return { correct: false, unsupported: false };
  const ids = result.claims.map(({ id }) => id);
  const acceptable = new Set(expected.acceptableIds.flat());
  const correct =
    result.status === expected.status &&
    expected.acceptableIds.some(
      (set) => set.length === ids.length && set.every((id) => ids.includes(id)),
    );
  const unsupported =
    (expected.status === 'unknown' && ids.length > 0) ||
    ids.some((id) => !acceptable.has(id));
  return { correct, unsupported };
}

export function summarize(
  samples: readonly Sample[],
  deadlineMs = SELECTOR_TIMEOUT_MS,
): GroupStats {
  const count = (outcome: Outcome) =>
    samples.filter((sample) => sample.outcome === outcome).length;
  const times = samples
    .filter(({ outcome }) => outcome === 'validated')
    .map(({ ms }) => ms);
  const correct = samples.filter((sample) => sample.correct).length;
  return {
    n: samples.length,
    validated: count('validated'),
    invalid: count('invalid'),
    timeouts: count('timeout'),
    errors: count('error'),
    correct,
    accuracy: samples.length ? correct / samples.length : null,
    unsupported: samples.filter((sample) => sample.unsupported).length,
    completionRate: samples.length ? count('validated') / samples.length : null,
    medianMs: percentile(times, MEDIAN),
    p95Ms: percentile(times, P95),
    allAttemptP95Ms: percentile(
      samples.map(({ ms, outcome }) =>
        outcome === 'validated' ? ms : Math.max(ms, deadlineMs),
      ),
      P95,
    ),
  };
}

export function byLocale(
  samples: readonly Sample[],
  deadlineMs = SELECTOR_TIMEOUT_MS,
) {
  return {
    en: summarize(
      samples.filter(({ locale }) => locale === 'en'),
      deadlineMs,
    ),
    de: summarize(
      samples.filter(({ locale }) => locale === 'de'),
      deadlineMs,
    ),
    all: summarize(samples, deadlineMs),
  };
}
