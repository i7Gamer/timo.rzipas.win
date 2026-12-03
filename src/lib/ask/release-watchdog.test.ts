// R5: a hung evaluator child cannot hold the release (or its lease) forever:
// the parent ends it at a bounded lifetime, escalates, and finally abandons it.
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { superviseChild } from '../../../tests/ask/release-watchdog.ts';

const LIFETIME_MS = 150;
const GRACE_MS = 50;
const SETTLE_MS = 400;
const REAL_CHILD_WAIT_MS = 15_000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A child that ignores every kill request. */
function stubbornChild() {
  const signals: (string | undefined)[] = [];
  const child = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    kill: (signal?: string) => {
      signals.push(signal);
      return true;
    },
  });
  return { child: child as unknown as ChildProcess, signals };
}

describe('superviseChild', () => {
  it(
    'ends a real hung child at its lifetime and says it expired',
    async () => {
      const child = spawn(process.execPath, [
        '-e',
        'setInterval(() => {}, 1000)',
      ]);
      const closed = new Promise((resolve) => child.once('close', resolve));
      const watch = superviseChild(
        child,
        { lifetimeMs: LIFETIME_MS, killGraceMs: GRACE_MS },
        () => undefined,
      );
      await closed;
      expect(watch.expired()).toBe(true);
    },
    REAL_CHILD_WAIT_MS,
  );

  it('escalates from a polite kill to a forced one, then abandons it', async () => {
    const { child, signals } = stubbornChild();
    let abandoned = 0;
    const watch = superviseChild(
      child,
      { lifetimeMs: LIFETIME_MS, killGraceMs: GRACE_MS },
      () => (abandoned += 1),
    );
    await wait(LIFETIME_MS + 2 * GRACE_MS + SETTLE_MS);
    expect(watch.expired()).toBe(true);
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(abandoned).toBe(1);
  });

  it('leaves a child that finishes in time alone, and stops its timers', async () => {
    const { child, signals } = stubbornChild();
    let abandoned = 0;
    const watch = superviseChild(
      child,
      { lifetimeMs: LIFETIME_MS, killGraceMs: GRACE_MS },
      () => (abandoned += 1),
    );
    child.emit('close', 0);
    await wait(LIFETIME_MS + 2 * GRACE_MS + SETTLE_MS);
    expect(watch.expired()).toBe(false);
    expect(signals).toEqual([]);
    expect(abandoned).toBe(0);
  });

  it('stops the escalation once the child closes after the polite kill', async () => {
    const { child, signals } = stubbornChild();
    const watch = superviseChild(
      child,
      { lifetimeMs: LIFETIME_MS, killGraceMs: GRACE_MS },
      () => undefined,
    );
    await wait(LIFETIME_MS + GRACE_MS / 2);
    child.emit('close', null);
    await wait(2 * GRACE_MS + SETTLE_MS);
    expect(signals).toEqual(['SIGTERM']);
    expect(watch.expired()).toBe(true);
  });
});
