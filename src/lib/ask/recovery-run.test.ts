import { describe, expect, it } from 'vitest';
import { COLD_EXPECTED, type RecoverySample } from '../../../tests/ask/gate.ts';
import {
  runRecovery,
  type RecoveryControl,
} from '../../../tests/ask/recovery.ts';

const POLL_MS = 100;
const TIMEOUT_MS = 1_000;
const canonical = (
  overrides: Partial<RecoverySample> = {},
): RecoverySample => ({
  httpStatus: 200,
  mode: 'local',
  status: 'answer',
  ids: [...COLD_EXPECTED.ids],
  citations: [...COLD_EXPECTED.citationIds],
  ms: 2_000,
  ...overrides,
});
const outage: RecoverySample = { httpStatus: 503, mode: null };
const fallback = canonical({ mode: 'index' });

function harness(samples: (RecoverySample | Error)[]) {
  const events: string[] = [];
  let clock = 0;
  const queue = [...samples];
  const control: RecoveryControl = {
    cut: async () => void events.push('cut'),
    restore: async () => void events.push('restore'),
  };
  const run = () =>
    runRecovery({
      ask: async () => {
        events.push('ask');
        const next = queue.shift() ?? outage;
        if (next instanceof Error) throw next;
        return { ...next };
      },
      control,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        events.push('sleep');
      },
      timeoutMs: TIMEOUT_MS,
      pollMs: POLL_MS,
    });
  return { run, events };
}

describe('runRecovery', () => {
  it('cuts after the first answer, restores after the outage request and recovers', async () => {
    const { run, events } = harness([canonical(), outage, canonical()]);
    const report = await run();
    expect(events).toEqual(['ask', 'cut', 'ask', 'restore', 'sleep', 'ask']);
    expect(report.recovered).toBe(true);
    expect(report.attempts).toBe(1);
    expect(report.recoveredAfterMs).toBe(POLL_MS);
    expect(report.before?.httpStatus).toBe(200);
    expect(report.duringOutage).toEqual(outage);
    expect(report.afterResume).toHaveLength(1);
  });

  it('keeps polling through fallbacks and outages until the canonical answer returns', async () => {
    const { run } = harness([
      canonical(),
      outage,
      outage,
      fallback,
      canonical(),
    ]);
    const report = await run();
    expect(report.recovered).toBe(true);
    expect(report.attempts).toBe(3);
    expect(report.afterResume.map(({ at }) => at)).toEqual([100, 200, 300]);
    expect(report.recoveredAfterMs).toBe(300);
  });

  it('gives up after the timeout and reports no recovery', async () => {
    const { run, events } = harness([canonical(), outage]);
    const report = await run();
    expect(report.recovered).toBe(false);
    expect(report.afterResume).toHaveLength(TIMEOUT_MS / POLL_MS);
    expect(report.failures).toContain(
      'no canonical answer after the outage ended',
    );
    expect(events.at(-1)).toBe('ask');
  });

  it('does not count an outage that was a fallback answer', async () => {
    const { run } = harness([canonical(), fallback, canonical()]);
    const report = await run();
    expect(report.recovered).toBe(false);
    expect(report.failures.join(' ')).toContain('did not see an outage');
  });

  it('restores the connection even when the outage request throws', async () => {
    const { run, events } = harness([canonical(), new Error('boom')]);
    await expect(run()).rejects.toThrow('boom');
    expect(events).toEqual(['ask', 'cut', 'ask', 'restore']);
  });

  it('does not restore when the cut itself failed', async () => {
    const events: string[] = [];
    await expect(
      runRecovery({
        ask: async () => canonical(),
        control: {
          cut: async () => {
            throw new Error('docker down');
          },
          restore: async () => void events.push('restore'),
        },
        now: () => 0,
        sleep: async () => undefined,
        timeoutMs: TIMEOUT_MS,
        pollMs: POLL_MS,
      }),
    ).rejects.toThrow('docker down');
    expect(events).toEqual([]);
  });
});
