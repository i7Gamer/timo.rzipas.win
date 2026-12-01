// Latency evidence next to its targets: the gate threshold stays as it is, and
// Timo's tighter warm goal and both cold scopes are reported beside it.
import { MODEL_GATE, TARGET_WARM_P95_MS } from './gate.ts';

export interface LatencyReport {
  warmP95Ms: number | null;
  targetMs: number;
  gateMs: number;
  /** null when there is no warm measurement. */
  meetsTarget: boolean | null;
  meetsGate: boolean | null;
  /** Restart command until the server reported ready (llama-server only). */
  restartToReadyMs: number | null;
  /** The first request after the model reported ready. */
  coldAfterReadyMs: number | null;
  /** Restart command to the first answer (llama-server only). */
  coldRestartToAnswerMs: number | null;
}

export function latencyReport(timings: {
  warmP95Ms: number | null;
  coldMs: number | null;
  restartToReadyMs?: number | null;
  coldRestartToAnswerMs?: number | null;
}): LatencyReport {
  const { warmP95Ms } = timings;
  return {
    warmP95Ms,
    targetMs: TARGET_WARM_P95_MS,
    gateMs: MODEL_GATE.warmP95Ms,
    // Strictly under: exactly at the target does not meet it.
    meetsTarget: warmP95Ms === null ? null : warmP95Ms < TARGET_WARM_P95_MS,
    meetsGate: warmP95Ms === null ? null : warmP95Ms <= MODEL_GATE.warmP95Ms,
    restartToReadyMs: timings.restartToReadyMs ?? null,
    coldAfterReadyMs: timings.coldMs,
    coldRestartToAnswerMs: timings.coldRestartToAnswerMs ?? null,
  };
}

/** The report as printed lines; a missed target is said, not hidden. */
export function latencyLines(report: LatencyReport) {
  const warm =
    report.warmP95Ms === null
      ? 'warm p95: not measured'
      : `warm p95 ${report.warmP95Ms} ms: ${report.meetsTarget ? 'meets' : 'misses'} the ${report.targetMs} ms target, ${report.meetsGate ? 'within' : 'over'} the ${report.gateMs} ms gate`;
  const ms = (value: number | null) =>
    value === null ? 'not measured' : `${value} ms`;
  return [
    warm,
    `cold, restart to ready: ${ms(report.restartToReadyMs)}`,
    `cold, restart to first answer: ${ms(report.coldRestartToAnswerMs)}`,
    `cold, first request after ready: ${ms(report.coldAfterReadyMs)}`,
  ];
}
