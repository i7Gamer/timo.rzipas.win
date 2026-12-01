import { describe, expect, it } from 'vitest';
import {
  COLD_EXPECTED,
  RECOVERY_DEADLINE_MS,
  type RecoverySample,
} from '../../../tests/ask/gate.ts';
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
  modelCalls: 1,
  ...overrides,
});
const outage: RecoverySample = { httpStatus: 503, mode: null };
const fallback = canonical({ mode: 'index' });

function harness(
  samples: (RecoverySample | Error)[],
  { askMs = 0 }: { askMs?: number } = {},
) {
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
        clock += askMs;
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
    // The poll that would start exactly at the deadline never runs.
    expect(report.afterResume).toHaveLength(TIMEOUT_MS / POLL_MS - 1);
    expect(report.failures).toContain(
      'no canonical answer after the outage ended',
    );
    expect(events.at(-1)).toBe('sleep');
  });

  it('stops polling once the absolute deadline has passed', async () => {
    const { run } = harness([canonical(), outage], { askMs: 400 });
    const report = await run();
    // each poll takes 100 ms sleep + 400 ms ask: at 500, then at 1000 = deadline
    expect(report.afterResume.map(({ at }) => at)).toEqual([500, 1_000]);
    expect(report.recovered).toBe(false);
  });

  it('rejects a canonical answer that finishes after the absolute deadline', async () => {
    // the ask itself takes longer than the whole window
    const { run } = harness([canonical(), outage, canonical()], {
      askMs: 0,
    });
    const slow = harness([canonical(), outage, canonical()], {
      askMs: TIMEOUT_MS,
    });
    expect((await run()).recovered).toBe(true);
    const report = await slow.run();
    expect(report.recovered).toBe(false);
    expect(report.recoveredAfterMs).toBeNull();
    expect(report.failures.join(' ')).toContain('recovery deadline');
  });

  it('requires a model call on the sentinels before and after', async () => {
    const after = await harness([
      canonical(),
      outage,
      canonical({ modelCalls: 0 }),
    ]).run();
    expect(after.recovered).toBe(false);
    const before = await harness([
      canonical({ modelCalls: 0 }),
      outage,
      canonical(),
    ]).run();
    expect(before.recovered).toBe(false);
  });

  it('exports the 120 s recovery window', () => {
    expect(RECOVERY_DEADLINE_MS).toBe(120_000);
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

describe('recovery budget (O6)', () => {
  it('gives every poll the remaining budget and none at the deadline', async () => {
    let clock = 0;
    const budgets: (number | undefined)[] = [];
    const report = await runRecovery({
      ask: async (budgetMs) => {
        budgets.push(budgetMs);
        return outage;
      },
      control: { cut: async () => undefined, restore: async () => undefined },
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      timeoutMs: TIMEOUT_MS,
      pollMs: POLL_MS,
    });
    expect(report.recovered).toBe(false);
    // before and outage asks are outside the deadline; polls get what is left.
    expect(budgets.slice(0, 2)).toEqual([undefined, undefined]);
    expect(budgets.slice(2)).toEqual(
      Array.from(
        { length: TIMEOUT_MS / POLL_MS - 1 },
        (_, i) => TIMEOUT_MS - (i + 1) * POLL_MS,
      ),
    );
  });
});
