// The --recovery run: an outage on one gateway process, then polling until
// the canonical answer returns. The way Ollama is cut (Compose pause or the
// remote proxy) and the clock are injected so the sequence is unit-tested.
import { isCanonical, recoveryOutcome, type RecoverySample } from './gate.ts';
import { budgetSpent } from './budget.ts';
import { withCleanupScope } from './scope.ts';

export interface RecoveryControl {
  cut(): Promise<void>;
  restore(): Promise<void>;
}

/**
 * Asks once before the outage; only a canonical baseline that made a model
 * call lets it cut Ollama (a 429 or a fallback baseline proves nothing about
 * an outage, so nothing is cut and the run fails). Then it cuts Ollama, asks once during it (always
 * restoring afterwards), then asks every `pollMs` until the canonical answer
 * returns. `timeoutMs` is an absolute deadline from the end of restoration:
 * no poll starts at or after it, a sleep never runs beyond it, every poll gets
 * the remaining budget, and an answer that finishes after it does not count.
 * The gateway is never restarted.
 */
export async function runRecovery({
  ask,
  control,
  now,
  sleep,
  timeoutMs,
  pollMs,
}: {
  /** `budgetMs` is the time left to the deadline; absent outside polling. */
  ask: (budgetMs?: number) => Promise<RecoverySample>;
  control: RecoveryControl;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
  pollMs: number;
}) {
  const before = await ask();
  const afterResume: RecoverySample[] = [];
  if (!isCanonical(before) || (before.modelCalls ?? 0) <= 0) {
    return {
      before,
      duringOutage: null,
      afterResume,
      ...recoveryOutcome({
        before,
        duringOutage: null,
        afterResume,
        deadlineMs: timeoutMs,
      }),
    };
  }
  await control.cut();
  let duringOutage: RecoverySample;
  try {
    duringOutage = await ask();
  } finally {
    await control.restore();
  }
  const resumed = now();
  const outcome = () =>
    recoveryOutcome({
      before,
      duringOutage,
      afterResume,
      deadlineMs: timeoutMs,
    });
  for (;;) {
    const remaining = timeoutMs - (now() - resumed);
    if (budgetSpent(remaining)) break;
    await sleep(Math.min(pollMs, remaining));
    const left = timeoutMs - (now() - resumed);
    if (budgetSpent(left)) break;
    const sample = await ask(left);
    afterResume.push({ ...sample, at: Math.round(now() - resumed) });
    if (outcome().recovered) break;
  }
  return { before, duringOutage, afterResume, ...outcome() };
}

/** What the evaluator holds for the outage: closed with the scope. */
export interface Closable {
  close(): void | Promise<void>;
}

/**
 * The whole recovery run in one cleanup scope. `validate` runs first, so a
 * configuration refusal acquires nothing; then the proxy (if any) is started
 * into the scope, `prepare` runs (reset, warm-up) and the recovery follows.
 * The proxy is closed on success, refusal, timeout or error.
 */
export function runScopedRecovery<P extends Closable>({
  validate,
  startProxy,
  prepare,
  controlFor,
  ...recovery
}: {
  validate: () => Promise<void>;
  startProxy: (() => Promise<P>) | null;
  prepare: () => Promise<void>;
  controlFor: (proxy: P | undefined) => RecoveryControl;
} & Omit<Parameters<typeof runRecovery>[0], 'control'>) {
  return withCleanupScope(async (scope) => {
    await validate();
    const proxy = startProxy
      ? scope.add(await startProxy(), (resource) => resource.close())
      : undefined;
    await prepare();
    return runRecovery({ ...recovery, control: controlFor(proxy) });
  });
}
