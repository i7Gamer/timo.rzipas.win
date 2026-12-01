// O7 and the cleanup half of O3: validate before acquiring, acquire into one
// scope, roll back on any failure and close everything.
import { describe, expect, it, vi } from 'vitest';
import { COLD_EXPECTED, type RecoverySample } from '../../../tests/ask/gate.ts';
import {
  runScopedRecovery,
  type RecoveryControl,
} from '../../../tests/ask/recovery.ts';
import { CleanupScope, withCleanupScope } from '../../../tests/ask/scope.ts';

describe('CleanupScope', () => {
  it('closes resources in reverse order and only once', async () => {
    const order: string[] = [];
    const scope = new CleanupScope();
    scope.add('a', async (name) => void order.push(name));
    scope.add('b', (name) => void order.push(name));
    await scope.close();
    await scope.close();
    expect(order).toEqual(['b', 'a']);
  });

  it('runs every closer even when one fails, then reports all failures', async () => {
    const order: string[] = [];
    const scope = new CleanupScope();
    scope.add(1, () => void order.push('first'));
    scope.add(2, () => {
      throw new Error('boom');
    });
    scope.add(3, () => void order.push('third'));
    await expect(scope.close()).rejects.toThrow(/boom/);
    expect(order).toEqual(['third', 'first']);
  });

  it('returns the resource it was given', () => {
    const resource = { id: 1 };
    expect(new CleanupScope().add(resource, () => undefined)).toBe(resource);
  });
});

describe('withCleanupScope', () => {
  it('closes on success and returns the value', async () => {
    const close = vi.fn();
    const value = await withCleanupScope(async (scope) => {
      scope.add('r', close);
      return 7;
    });
    expect(value).toBe(7);
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes on a thrown error and keeps that error', async () => {
    const close = vi.fn();
    await expect(
      withCleanupScope(async (scope) => {
        scope.add('r', close);
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps the original error when closing fails too', async () => {
    await expect(
      withCleanupScope(async (scope) => {
        scope.add('r', () => {
          throw new Error('close failed');
        });
        throw new Error('original');
      }),
    ).rejects.toThrow('original');
  });

  it('surfaces a close failure after a success', async () => {
    await expect(
      withCleanupScope(async (scope) => {
        scope.add('r', () => {
          throw new Error('close failed');
        });
      }),
    ).rejects.toThrow('close failed');
  });
});

describe('runScopedRecovery', () => {
  const canonical = (): RecoverySample => ({
    httpStatus: 200,
    mode: 'local',
    status: 'answer',
    ids: [...COLD_EXPECTED.ids],
    citations: [...COLD_EXPECTED.citationIds],
    ms: 1_000,
    modelCalls: 1,
  });
  const outage: RecoverySample = { httpStatus: 503, mode: null };
  const control: RecoveryControl = {
    cut: async () => undefined,
    restore: async () => undefined,
  };

  function setup(
    over: Partial<
      Parameters<typeof runScopedRecovery<{ close(): void }>>[0]
    > = {},
  ) {
    const events: string[] = [];
    const proxy = { close: () => void events.push('proxy closed') };
    const queue: RecoverySample[] = [canonical(), outage, canonical()];
    let clock = 0;
    const options = {
      validate: async () => void events.push('validate'),
      startProxy: async () => {
        events.push('proxy started');
        return proxy;
      },
      prepare: async () => void events.push('prepare'),
      controlFor: () => control,
      ask: async () => queue.shift() ?? outage,
      now: () => clock,
      sleep: async (ms: number) => void (clock += ms),
      timeoutMs: 1_000,
      pollMs: 100,
      ...over,
    };
    return { events, run: () => runScopedRecovery(options) };
  }

  it('validates first, then acquires, then closes on success', async () => {
    const { run, events } = setup();
    const report = await run();
    expect(report.recovered).toBe(true);
    expect(events).toEqual([
      'validate',
      'proxy started',
      'prepare',
      'proxy closed',
    ]);
  });

  it('acquires nothing when validation refuses (O7)', async () => {
    const startProxy = vi.fn();
    const { run, events } = setup({
      validate: async () => {
        throw new Error('bad configuration');
      },
      startProxy,
    });
    await expect(run()).rejects.toThrow('bad configuration');
    expect(startProxy).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('rolls the proxy back when preparation fails', async () => {
    const { run, events } = setup({
      prepare: async () => {
        throw new Error('gateway did not warm up');
      },
    });
    await expect(run()).rejects.toThrow('did not warm up');
    expect(events).toEqual(['validate', 'proxy started', 'proxy closed']);
  });

  it('closes the proxy when the recovery run itself fails', async () => {
    const { run, events } = setup({
      ask: async () => {
        throw new Error('network down');
      },
    });
    await expect(run()).rejects.toThrow('network down');
    expect(events.at(-1)).toBe('proxy closed');
  });

  it('works without a proxy (Compose pause)', async () => {
    const { run, events } = setup({ startProxy: null });
    expect((await run()).recovered).toBe(true);
    expect(events).toEqual(['validate', 'prepare']);
  });

  it('closes a proxy that started but whose later start step threw', async () => {
    const closed = vi.fn();
    const { run } = setup({
      startProxy: async () => ({ close: closed }),
      prepare: async () => {
        throw new Error('x');
      },
    });
    await expect(run()).rejects.toThrow('x');
    expect(closed).toHaveBeenCalledOnce();
  });
});
