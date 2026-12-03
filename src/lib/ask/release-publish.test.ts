// R5: one bounded operation lease per stack, shared by every receipt path. A
// monotonic generation (registered before preflight) orders attempts; the random
// attempt ID is identity only. Only the latest, live generation may update
// "current", and everything else keeps its own result without looking current.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  exitCodeFor,
  inspectLock,
  newAttemptId,
  pendingVerdict,
  publishVerdict,
  registerAttempt,
  rejectedVerdict,
  resultPath,
  stackKey,
  type Registration,
  type Verdict,
} from '../../../tests/ask/release-publish.ts';

const SAME_MS = '20261201T100000000Z';
const idWith = (suffix: string) => `attempt-${SAME_MS}-${suffix}`;
const PARALLEL_ATTEMPTS = 12;
const LEASE_MS = 60_000;
const NOW = 1_800_000_000_000;
const SHORT_WAIT_MS = 60;
/** A clock that only moves when the lock wait sleeps: no real waiting. */
const virtualClock = (start = NOW) => {
  let time = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => time,
    delay: async (ms: number) => {
      slept.push(ms);
      time += ms;
    },
  };
};
/** Windows file locking is slow under a loaded full run. */
const SLOW_FS_TIMEOUT_MS = 30_000;
const DEAD_PID = 0x7ffffffe;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-publish-'));
  dirs.push(dir);
  return {
    dir,
    leaseRoot: join(dir, 'leases'),
    receiptPath: join(dir, 'receipt.json'),
    other: join(dir, 'other-name.json'),
  };
};
const current = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const green = (attemptId: string): Verdict => ({
  attemptId,
  releasable: true,
  blockers: [],
});
const register = (
  env: ReturnType<typeof setup>,
  attemptId: string,
  extra: Partial<Parameters<typeof registerAttempt>[0]> = {},
) =>
  registerAttempt({
    stack: 'project:ask-release',
    attemptId,
    receiptPath: env.receiptPath,
    leaseRoot: env.leaseRoot,
    ...extra,
  });
const publish = (
  receiptPath: string,
  registration: Registration,
  verdict = green(registration.attemptId),
  now?: number,
) =>
  publishVerdict(receiptPath, verdict, { immutable: true, registration, now });

describe('attempt IDs', () => {
  it('are distinct and path-safe', () => {
    const ids = Array.from({ length: 50 }, () => newAttemptId());
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^attempt-[0-9A-Za-z-]+$/);
  });
});

describe('verdict records', () => {
  it('a pending verdict is never a success and names its attempt', () => {
    const verdict = pendingVerdict(idWith('bbbbbbbb'));
    expect(verdict.releasable).toBe(false);
    expect(verdict.blockers.join('\n')).toMatch(/has not finished/);
  });

  it('a rejected verdict is never a success and says why', () => {
    const verdict = rejectedVerdict(idWith('b'), new Error('--candidate-sha'));
    expect(verdict.releasable).toBe(false);
    expect(verdict.blockers.join('\n')).toMatch(
      /was rejected before it ran: --candidate-sha/,
    );
    expect(rejectedVerdict('x', 'plain text').blockers.join()).toMatch(
      /plain text/,
    );
  });
});

describe('stackKey', () => {
  const receipt = '/a/receipt.json';
  it('names the Compose project first, then the origin, then the directory', () => {
    expect(
      stackKey({ project: 'p', origin: 'http://x', receiptPath: receipt }),
    ).toBe('project:p');
    expect(stackKey({ origin: 'http://x', receiptPath: receipt })).toBe(
      'origin:http://x',
    );
    expect(stackKey({ receiptPath: receipt })).toMatch(/^dir:/);
  });
  it('is the same for two receipt filenames of one project', () => {
    expect(stackKey({ project: 'p', receiptPath: '/a/one.json' })).toBe(
      stackKey({ project: 'p', receiptPath: '/b/two.json' }),
    );
  });
});

describe('registerAttempt', { timeout: SLOW_FS_TIMEOUT_MS }, () => {
  it('hands out a monotonic generation and publishes a pending verdict', async () => {
    const env = setup();
    const first = await register(env, idWith('aaaaaaaa'));
    const second = await register(env, idWith('bbbbbbbb'));
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(current(env.receiptPath).attemptId).toBe(idWith('bbbbbbbb'));
    expect(current(env.receiptPath).releasable).toBe(false);
  });

  it('overlays a stale green receipt before any preflight', async () => {
    const env = setup();
    mkdirSync(env.dir, { recursive: true });
    writeFileSync(env.receiptPath, JSON.stringify(green('attempt-old')));
    await register(env, idWith('aaaaaaaa'));
    expect(current(env.receiptPath).releasable).toBe(false);
  });

  it('overlapping same-millisecond registrations get distinct generations', async () => {
    const env = setup();
    const ids = Array.from({ length: PARALLEL_ATTEMPTS }, (_, index) =>
      idWith(String(index).padStart(8, '0')),
    );
    const registrations = await Promise.all(ids.map((id) => register(env, id)));
    const generations = registrations.map((entry) => entry.generation);
    expect(new Set(generations).size).toBe(ids.length);
    expect(readdirSync(env.dir).filter((name) => /\.tmp/.test(name))).toEqual(
      [],
    );
  });

  it('records which unfinished earlier attempt it recovered or superseded', async () => {
    const env = setup();
    await register(env, idWith('aaaaaaaa'), { now: NOW, leaseMs: LEASE_MS });
    await register(env, idWith('bbbbbbbb'), {
      now: NOW + LEASE_MS + 1,
      leaseMs: LEASE_MS,
    });
    expect(current(env.receiptPath).notes.join('\n')).toMatch(
      /attempt-\S+-aaaaaaaa never finished \(its lease expired\)/,
    );
    await register(env, idWith('cccccccc'), {
      now: NOW + LEASE_MS + 2,
      leaseMs: LEASE_MS,
    });
    expect(current(env.receiptPath).notes.join('\n')).toMatch(
      /supersedes attempt-\S+-bbbbbbbb, which may still be running/,
    );
  });
});

describe('publishVerdict', { timeout: SLOW_FS_TIMEOUT_MS }, () => {
  it('a newer attempt wins over an older one with a larger random suffix', async () => {
    const env = setup();
    const older = await register(env, idWith('ffffffff'));
    const newer = await register(env, idWith('00000000'));
    const refusal = await publish(
      env.receiptPath,
      newer,
      rejectedVerdict(newer.attemptId, 'bad flag'),
    );
    const late = await publish(env.receiptPath, older);
    expect(refusal).toEqual({ published: true });
    expect(late).toEqual({
      published: false,
      reason: 'superseded',
      supersededBy: newer.attemptId,
    });
    expect(current(env.receiptPath).attemptId).toBe(newer.attemptId);
    expect(current(env.receiptPath).releasable).toBe(false);
  });

  it('the superseded success keeps its own file but never looks green', async () => {
    const env = setup();
    const older = await register(env, idWith('ffffffff'));
    const newer = await register(env, idWith('00000000'));
    await publish(env.receiptPath, older);
    const own = current(resultPath(env.receiptPath, older.attemptId));
    expect(own.releasable).toBe(false);
    expect(own.superseded).toBe(true);
    expect(own.blockers.join('\n')).toMatch(
      new RegExp(`superseded by ${newer.attemptId}`),
    );
  });

  it('two filenames for one stack never leave a green stale receipt', async () => {
    const env = setup();
    const first = await register(env, idWith('aaaaaaaa'));
    const second = await register(env, idWith('bbbbbbbb'), {
      receiptPath: env.other,
    });
    // The first filename now reports the newer attempt, not its own pending.
    expect(current(env.receiptPath).attemptId).toBe(second.attemptId);
    const late = await publish(env.receiptPath, first);
    expect(late.published).toBe(false);
    expect(current(env.receiptPath).releasable).toBe(false);
    expect(current(env.other).attemptId).toBe(second.attemptId);
  });

  it('completions arriving in reverse order leave the newest current', async () => {
    const env = setup();
    const regs: Registration[] = [];
    for (let index = 0; index < PARALLEL_ATTEMPTS; index += 1)
      regs.push(await register(env, idWith(`${99 - index}`.padStart(8, '0'))));
    const newest = regs[regs.length - 1]!;
    const outcomes = await Promise.all(
      [...regs].reverse().map((entry) => publish(env.receiptPath, entry)),
    );
    expect(outcomes.filter((outcome) => outcome.published)).toHaveLength(1);
    expect(current(env.receiptPath).attemptId).toBe(newest.attemptId);
    for (const entry of regs)
      expect(
        current(resultPath(env.receiptPath, entry.attemptId)).attemptId,
      ).toBe(entry.attemptId);
    expect(
      readdirSync(env.dir).filter((name) => /\.tmp|\.lock/.test(name)),
    ).toEqual([]);
  });

  it('keeps an immutable per-attempt result and refuses to rewrite it', async () => {
    const env = setup();
    const entry = await register(env, idWith('aaaaaaaa'));
    await publish(env.receiptPath, entry);
    expect(current(env.receiptPath).releasable).toBe(true);
    await expect(
      publish(
        env.receiptPath,
        entry,
        rejectedVerdict(entry.attemptId, 'again'),
      ),
    ).rejects.toThrow(/already has a result/);
    expect(current(env.receiptPath).releasable).toBe(true);
  });

  it('an attempt may replace its own pending verdict, with and without a result file', async () => {
    const env = setup();
    const entry = await register(env, idWith('aaaaaaaa'));
    await publishVerdict(env.receiptPath, pendingVerdict(entry.attemptId), {
      immutable: false,
      registration: entry,
    });
    await publish(env.receiptPath, entry);
    expect(current(env.receiptPath).releasable).toBe(true);
  });

  it('an expired attempt is not current, whatever its generation', async () => {
    const env = setup();
    const entry = await register(env, idWith('aaaaaaaa'), {
      now: NOW,
      leaseMs: LEASE_MS,
    });
    const outcome = await publish(
      env.receiptPath,
      entry,
      green(entry.attemptId),
      NOW + LEASE_MS + 1,
    );
    expect(outcome).toEqual({ published: false, reason: 'expired' });
    expect(current(env.receiptPath).releasable).toBe(false);
    const own = current(resultPath(env.receiptPath, entry.attemptId));
    expect(own.releasable).toBe(false);
    expect(own.blockers.join('\n')).toMatch(/lease expired/);
  });
});

describe('exitCodeFor', () => {
  it('only a current, published success exits 0', () => {
    expect(exitCodeFor(true, { published: true })).toBe(0);
    expect(exitCodeFor(false, { published: true })).toBe(1);
    expect(
      exitCodeFor(true, {
        published: false,
        reason: 'superseded',
        supersededBy: 'x',
      }),
    ).toBe(1);
    expect(exitCodeFor(true, { published: false, reason: 'expired' })).toBe(1);
  });
});

describe('the lock holder', { timeout: SLOW_FS_TIMEOUT_MS }, () => {
  const holderFile = (env: ReturnType<typeof setup>) => {
    const dir = join(env.leaseRoot, readdirSync(env.leaseRoot)[0]!, 'lock');
    return { dir, file: join(dir, 'holder.json') };
  };
  const plantHolder = async (
    env: ReturnType<typeof setup>,
    holder: Record<string, unknown>,
  ) => {
    await register(env, idWith('seed0000')); // creates the stack directory
    const { dir, file } = holderFile(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(holder));
    return dir;
  };

  it('is free when nobody holds it', async () => {
    const env = setup();
    await register(env, idWith('aaaaaaaa'));
    const stackDir = join(env.leaseRoot, readdirSync(env.leaseRoot)[0]!);
    expect(inspectLock(stackDir, NOW).state).toBe('free');
    expect(existsSync(join(stackDir, 'lock'))).toBe(false);
  });

  it('reclaims a holder whose process is gone', async () => {
    const env = setup();
    await plantHolder(env, {
      pid: DEAD_PID,
      token: 'x',
      expiresAt: Date.now() + LEASE_MS,
    });
    const stackDir = join(env.leaseRoot, readdirSync(env.leaseRoot)[0]!);
    expect(inspectLock(stackDir, Date.now()).state).toBe('interrupted');
    const entry = await register(env, idWith('aaaaaaaa'), {
      lockWaitMs: SHORT_WAIT_MS,
      lockClock: virtualClock(),
    });
    expect(entry.generation).toBeGreaterThan(1);
  });

  it('reclaims an expired holder', async () => {
    const env = setup();
    await plantHolder(env, {
      pid: process.pid,
      token: 'x',
      expiresAt: Date.now() - 1,
    });
    const stackDir = join(env.leaseRoot, readdirSync(env.leaseRoot)[0]!);
    expect(inspectLock(stackDir, Date.now()).state).toBe('expired');
    await register(env, idWith('aaaaaaaa'), {
      lockWaitMs: SHORT_WAIT_MS,
      lockClock: virtualClock(),
    });
  });

  it('waits for a live holder and then names it', async () => {
    const env = setup();
    await plantHolder(env, {
      pid: process.pid,
      token: 'x',
      expiresAt: Date.now() + LEASE_MS,
    });
    await expect(
      register(env, idWith('aaaaaaaa'), {
        lockWaitMs: SHORT_WAIT_MS,
        lockClock: virtualClock(),
      }),
    ).rejects.toThrow(/held by pid \d+/);
  });

  it('gives up exactly when the virtual wait has passed', async () => {
    const env = setup();
    await plantHolder(env, {
      pid: process.pid,
      token: 'x',
      expiresAt: Date.now() + LEASE_MS,
    });
    const clock = virtualClock();
    await expect(
      register(env, idWith('aaaaaaaa'), {
        lockWaitMs: SHORT_WAIT_MS,
        lockClock: clock,
      }),
    ).rejects.toThrow(/held by pid/);
    const waited = clock.slept.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(SHORT_WAIT_MS);
    expect(waited).toBeLessThan(SHORT_WAIT_MS * 2);
  });

  it('does not remove a lock somebody else took over', async () => {
    const env = setup();
    const dir = await plantHolder(env, {
      pid: process.pid,
      token: 'someone-else',
      expiresAt: Date.now() + LEASE_MS,
    });
    const entry = await register(env, idWith('aaaaaaaa'), {
      lockWaitMs: SHORT_WAIT_MS,
      lockClock: virtualClock(),
    }).catch(() => null);
    expect(entry).toBeNull();
    expect(existsSync(dir)).toBe(true);
  });
});
