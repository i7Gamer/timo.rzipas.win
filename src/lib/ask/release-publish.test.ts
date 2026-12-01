// R2: every attempt publishes its own immutable result and atomically replaces
// the current verdict, and a late writer can never replace a newer attempt.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  attemptOrder,
  newAttemptId,
  pendingVerdict,
  publishVerdict,
  rejectedVerdict,
  resultPath,
} from '../../../tests/ask/release-publish.ts';

const OLD = 'attempt-20261201T090000000Z-aaaaaaaa';
const NEW = 'attempt-20261201T100000000Z-bbbbbbbb';
const PARALLEL_ATTEMPTS = 12;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-publish-'));
  dirs.push(dir);
  return { dir, receiptPath: join(dir, 'receipt.json') };
};
const current = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const green = (attemptId: string) => ({
  attemptId,
  releasable: true,
  blockers: [],
});

describe('attempt order', () => {
  it('makes distinct, path-safe IDs that sort by start time', () => {
    const ids = Array.from({ length: 50 }, () => newAttemptId());
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^attempt-[0-9A-Za-z-]+$/);
    expect(attemptOrder(OLD, NEW)).toBeLessThan(0);
    expect(attemptOrder(NEW, OLD)).toBeGreaterThan(0);
    expect(attemptOrder(NEW, NEW)).toBe(0);
  });
});

describe('verdict records', () => {
  it('a pending verdict is never a success and names its attempt', () => {
    const verdict = pendingVerdict(NEW);
    expect(verdict.releasable).toBe(false);
    expect(verdict.attemptId).toBe(NEW);
    expect(verdict.blockers.join('\n')).toMatch(/has not finished/);
  });

  it('a rejected verdict is never a success and says why', () => {
    const verdict = rejectedVerdict(NEW, new Error('--candidate-sha missing'));
    expect(verdict.releasable).toBe(false);
    expect(verdict.blockers.join('\n')).toMatch(
      /was rejected before it ran: --candidate-sha missing/,
    );
    expect(rejectedVerdict(NEW, 'plain text').blockers.join()).toMatch(
      /plain text/,
    );
  });
});

describe('publishVerdict', () => {
  it('publishes a pending verdict over an older green receipt', async () => {
    const { receiptPath } = setup();
    await writeFile(receiptPath, JSON.stringify(green(OLD)));
    const result = await publishVerdict(receiptPath, pendingVerdict(NEW), {
      immutable: false,
    });
    expect(result).toEqual({ published: true });
    expect(current(receiptPath).releasable).toBe(false);
    expect(current(receiptPath).attemptId).toBe(NEW);
  });

  it('keeps an immutable per-attempt result and refuses to rewrite it', async () => {
    const { receiptPath } = setup();
    await publishVerdict(receiptPath, green(NEW), { immutable: true });
    expect(current(resultPath(receiptPath, NEW)).releasable).toBe(true);
    await expect(
      publishVerdict(receiptPath, rejectedVerdict(NEW, 'again'), {
        immutable: true,
      }),
    ).rejects.toThrow(/already has a result/);
    expect(current(resultPath(receiptPath, NEW)).releasable).toBe(true);
  });

  it('a late writer never replaces a newer attempt, but keeps its own result', async () => {
    const { receiptPath } = setup();
    await publishVerdict(receiptPath, pendingVerdict(NEW), {
      immutable: false,
    });
    const late = await publishVerdict(receiptPath, green(OLD), {
      immutable: true,
    });
    expect(late).toEqual({ published: false, supersededBy: NEW });
    expect(current(receiptPath).attemptId).toBe(NEW);
    expect(current(receiptPath).releasable).toBe(false);
    expect(current(resultPath(receiptPath, OLD)).releasable).toBe(true);
  });

  it('lets an attempt replace its own pending verdict', async () => {
    const { receiptPath } = setup();
    await publishVerdict(receiptPath, pendingVerdict(NEW), {
      immutable: false,
    });
    await publishVerdict(receiptPath, green(NEW), { immutable: true });
    expect(current(receiptPath).releasable).toBe(true);
  });

  it.each([
    ['not JSON', '{'],
    ['not an object', '[]'],
    ['without an attempt', '{"releasable":true}'],
  ])('replaces a current receipt that is %s', async (_name, text) => {
    const { receiptPath } = setup();
    await writeFile(receiptPath, text);
    await publishVerdict(receiptPath, pendingVerdict(NEW), {
      immutable: false,
    });
    expect(current(receiptPath).attemptId).toBe(NEW);
  });

  it('overlapping attempts always leave the newest one current', async () => {
    const { dir, receiptPath } = setup();
    const ids = Array.from(
      { length: PARALLEL_ATTEMPTS },
      (_, index) =>
        `attempt-20261201T1000${String(index).padStart(2, '0')}000Z-cafe0000`,
    );
    await Promise.all(
      [...ids]
        .reverse()
        .map((id) =>
          publishVerdict(receiptPath, green(id), { immutable: true }),
        ),
    );
    expect(current(receiptPath).attemptId).toBe(ids[ids.length - 1]);
    for (const id of ids)
      expect(current(resultPath(receiptPath, id)).attemptId).toBe(id);
    // No temp file or lock is left behind.
    expect(
      readdirSync(dir).filter((name) => /\.tmp|\.lock/.test(name)),
    ).toEqual([]);
  });
});
