// Timo's decision rules, applied to the warm results of every combination.
import {
  ACCURACY_GAIN_MIN,
  ACCURACY_LOSS_TOLERANCE,
  BASELINE_MODEL,
  BASELINE_RUNTIME,
  CANDIDATE_MODEL,
  CANDIDATE_RUNTIME,
  SPEEDUP_MIN,
  WARM_P95_LIMIT_MS,
  type ModelKey,
  type Runtime,
} from './config.ts';

export interface WarmStats {
  accuracy: number | null;
  unsupported: number;
  /** Validated answers over all attempts. */
  completionRate: number | null;
  /** Success-only p95: reported for diagnosis, never compared. */
  p95Ms: number | null;
  /** p95 over all attempts, failures charged at least the deadline. */
  allAttemptP95Ms: number | null;
}

/** Keyed "runtime/model", e.g. "ollama/qwen3-1.7b". */
export type WarmResults = Record<string, WarmStats | undefined>;

export interface Verdict {
  runtime: Runtime;
  model: ModelKey;
  line: string;
  reasons: string[];
  /** Success-only p95 of every measured combination. */
  diagnostics: string[];
}

const PRECISION = 1e6;
const round = (value: number) => Math.round(value * PRECISION) / PRECISION;
const PERCENT = 100;
const pct = (value: number) => `${round(value * PERCENT)}%`;
const ms = (value: number | null) =>
  value === null ? 'n/a' : `${Math.round(value)} ms`;
const NAMES: Record<string, string> = {
  ollama: 'Ollama',
  'llama-server': 'llama-server',
  'qwen3-1.7b': 'Qwen3 1.7B',
  'qwen3-4b-2507': 'Qwen3 4B Instruct 2507',
};

export const resultKey = (runtime: Runtime, model: ModelKey) =>
  `${runtime}/${model}`;

/** Describes a completion-rate regression of `after` against `before`. */
function completionLoss(before: WarmStats, after: WarmStats) {
  if (before.completionRate === null || after.completionRate === null)
    return 'n/a, so it cannot be compared';
  return round(after.completionRate) < round(before.completionRate)
    ? `${pct(after.completionRate)} is below ${pct(before.completionRate)}`
    : undefined;
}

/** 4B replaces 1.7B only if it clears all three of Timo's conditions. */
function chooseModel(results: WarmResults, runtime: Runtime) {
  const small = results[resultKey(runtime, BASELINE_MODEL)];
  const big = results[resultKey(runtime, CANDIDATE_MODEL)];
  const where = NAMES[runtime];
  const reasons: string[] = [];
  if (!small || !big) {
    reasons.push(
      `${where}: ${!small ? NAMES[BASELINE_MODEL] : NAMES[CANDIDATE_MODEL]} not measured`,
    );
    return { model: BASELINE_MODEL, reasons, stats: small };
  }
  const gain =
    small.accuracy === null || big.accuracy === null
      ? null
      : round(big.accuracy - small.accuracy);
  if (gain === null || gain < ACCURACY_GAIN_MIN)
    reasons.push(
      `${where}: 4B accuracy gain ${gain === null ? 'n/a' : pct(gain)} is below ${pct(ACCURACY_GAIN_MIN)}`,
    );
  if (big.unsupported > small.unsupported)
    reasons.push(
      `${where}: 4B has more unsupported answers (${big.unsupported} vs ${small.unsupported})`,
    );
  if (big.allAttemptP95Ms === null || big.allAttemptP95Ms >= WARM_P95_LIMIT_MS)
    reasons.push(
      `${where}: 4B warm p95 over all attempts ${ms(big.allAttemptP95Ms)} is not under ${WARM_P95_LIMIT_MS} ms`,
    );
  const lost = completionLoss(small, big);
  if (lost) reasons.push(`${where}: 4B completion rate ${lost}`);
  return reasons.length
    ? { model: BASELINE_MODEL, reasons, stats: small }
    : { model: CANDIDATE_MODEL, reasons, stats: big };
}

export function decideVerdict(results: WarmResults): Verdict {
  const base = chooseModel(results, BASELINE_RUNTIME);
  const other = chooseModel(results, CANDIDATE_RUNTIME);
  const reasons = [...base.reasons];
  let switchRuntime = false;
  const { stats: before } = base;
  const { stats: after } = other;
  if (!before || !after) {
    reasons.push(
      `${NAMES[CANDIDATE_RUNTIME]} not measured against ${NAMES[BASELINE_RUNTIME]}`,
    );
  } else {
    const speedup =
      before.allAttemptP95Ms === null || after.allAttemptP95Ms === null
        ? null
        : round(1 - after.allAttemptP95Ms / before.allAttemptP95Ms);
    const unavailable = completionLoss(before, after);
    const slow = speedup === null || speedup < SPEEDUP_MIN;
    const lessAccurate =
      before.accuracy === null ||
      after.accuracy === null ||
      round(after.accuracy - before.accuracy) < -ACCURACY_LOSS_TOLERANCE;
    const lessSupported = after.unsupported > before.unsupported;
    if (unavailable)
      reasons.push(
        `${NAMES[CANDIDATE_RUNTIME]} completion rate ${unavailable}`,
      );
    if (slow)
      reasons.push(
        `${NAMES[CANDIDATE_RUNTIME]} speedup ${speedup === null ? 'n/a' : pct(speedup)} is below ${pct(SPEEDUP_MIN)}`,
      );
    if (lessAccurate)
      reasons.push(
        `${NAMES[CANDIDATE_RUNTIME]} accuracy ${after.accuracy === null ? 'n/a' : pct(after.accuracy)} is below ${before.accuracy === null ? 'n/a' : pct(before.accuracy)}`,
      );
    if (lessSupported)
      reasons.push(
        `${NAMES[CANDIDATE_RUNTIME]} has more unsupported answers (${after.unsupported} vs ${before.unsupported})`,
      );
    switchRuntime = !slow && !lessAccurate && !lessSupported && !unavailable;
    if (switchRuntime)
      reasons.push(
        `${NAMES[CANDIDATE_RUNTIME]} speedup ${pct(speedup!)} with no loss of correctness`,
      );
  }
  const runtime = switchRuntime ? CANDIDATE_RUNTIME : BASELINE_RUNTIME;
  const { model } = switchRuntime ? other : base;
  const action = switchRuntime
    ? `use ${NAMES[runtime]}`
    : `keep ${NAMES[runtime]}`;
  const diagnostics = Object.entries(results).flatMap(([key, value]) =>
    value ? [`${key} success-only p95 ${ms(value.p95Ms)}`] : [],
  );
  return {
    runtime,
    model,
    reasons,
    diagnostics,
    line: `Verdict: ${action} with ${NAMES[model]}. ${reasons.join('; ')}.`,
  };
}
