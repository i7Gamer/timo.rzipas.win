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
 * restoring afterwards), then asks every `pollMs` for up to `timeoutMs` until
 * the canonical answer returns. The gateway is never restarted.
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
  while (now() - resumed < timeoutMs) {
    await sleep(pollMs);
    const sample = await ask();
    afterResume.push({ ...sample, at: Math.round(now() - resumed) });
    if (recoveryOutcome({ before, duringOutage, afterResume }).recovered) break;
  }
  return {
    before,
    duringOutage,
    afterResume,
    ...recoveryOutcome({ before, duringOutage, afterResume }),
  };
}
