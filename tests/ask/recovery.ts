// The --recovery run: an outage on one gateway process, then polling until
// the canonical answer returns. The way Ollama is cut (Compose pause or the
// remote proxy) and the clock are injected so the sequence is unit-tested.
import { recoveryOutcome, type RecoverySample } from './gate.ts';

export interface RecoveryControl {
  cut(): Promise<void>;
  restore(): Promise<void>;
}

/**
 * Asks once before the outage, cuts Ollama, asks once during it (always
 * restoring afterwards), then asks every `pollMs` until the canonical answer
 * returns. `timeoutMs` is an absolute deadline from the end of restoration:
 * no poll starts once it has passed, a sleep never runs beyond it, and an
 * answer that finishes after it does not count. The gateway is never
 * restarted.
 */
export async function runRecovery({
  ask,
  control,
  now,
  sleep,
  timeoutMs,
  pollMs,
}: {
  ask: () => Promise<RecoverySample>;
  control: RecoveryControl;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
  pollMs: number;
}) {
  const before = await ask();
  await control.cut();
  let duringOutage: RecoverySample;
  try {
    duringOutage = await ask();
  } finally {
    await control.restore();
  }
  const resumed = now();
  const afterResume: RecoverySample[] = [];
  const outcome = () =>
    recoveryOutcome({
      before,
      duringOutage,
      afterResume,
      deadlineMs: timeoutMs,
    });
  for (;;) {
    const remaining = timeoutMs - (now() - resumed);
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
    const sample = await ask();
    afterResume.push({ ...sample, at: Math.round(now() - resumed) });
    if (outcome().recovered) break;
  }
  return { before, duringOutage, afterResume, ...outcome() };
}
