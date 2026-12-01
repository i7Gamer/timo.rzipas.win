// How a release attempt publishes its verdict. Node built-ins only: the release
// entry point imports this before anything that could fail, so every attempt can
// leave a non-success record first. Each attempt keeps its own immutable result
// file; the "current" receipt is replaced atomically and only by an attempt that
// is not older than the one already current, so a late writer cannot win.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const ATTEMPT_ID_BYTES = 4;
const LOCK_RETRY_MS = 10;
const LOCK_WAIT_MS = 10_000;
/** A lock this old belongs to a crashed attempt; the critical section is tiny. */
const LOCK_STALE_MS = 30_000;
const LOCK_SUFFIX = '.lock';
const TEMP_SUFFIX = '.tmp';
const ALREADY_EXISTS = 'EEXIST';

/** A unique, path-safe ID that sorts by start time (millisecond resolution). */
export const newAttemptId = () =>
  `attempt-${new Date().toISOString().replace(/[-:.]/g, '')}-${randomBytes(ATTEMPT_ID_BYTES).toString('hex')}`;

/** Negative when `a` started before `b`; IDs sort by their timestamp. */
export const attemptOrder = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;

/** The minimal shape every published verdict has. */
export interface Verdict {
  attemptId: string;
  releasable: boolean;
  blockers: string[];
  [key: string]: unknown;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The record an attempt leaves first, before it validates or imports anything. */
export const pendingVerdict = (attemptId: string): Verdict => ({
  attemptId,
  releasable: false,
  blockers: [`attempt ${attemptId} has not finished`],
});

/** The record of an attempt that was refused before any phase ran. */
export const rejectedVerdict = (
  attemptId: string,
  error: unknown,
): Verdict => ({
  attemptId,
  releasable: false,
  blockers: [
    `attempt ${attemptId} was rejected before it ran: ${errorText(error)}`,
  ],
});

/** Where an attempt's own, never rewritten, result lives. */
export const resultPath = (receiptPath: string, attemptId: string) =>
  join(dirname(receiptPath), `release-${attemptId}-receipt.json`);

const isCode = (error: unknown, code: string) =>
  Boolean(error) && (error as { code?: string }).code === code;

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The attempt the current receipt belongs to; null when unreadable. */
async function currentAttempt(receiptPath: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(receiptPath, 'utf8'));
    const id =
      parsed && typeof parsed === 'object'
        ? (parsed as { attemptId?: unknown }).attemptId
        : null;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

/** Runs `action` while holding the directory lock beside the receipt. */
async function withLock<T>(receiptPath: string, action: () => Promise<T>) {
  const lock = receiptPath + LOCK_SUFFIX;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (!isCode(error, ALREADY_EXISTS)) throw error;
      const age = await stat(lock).then(
        (info) => Date.now() - info.mtimeMs,
        () => 0,
      );
      if (age > LOCK_STALE_MS) await rm(lock, { recursive: true, force: true });
      else if (Date.now() > deadline)
        throw new Error(`could not lock ${receiptPath} for publishing`);
      else await delay(LOCK_RETRY_MS);
    }
  }
  try {
    return await action();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

export type PublishOutcome =
  { published: true } | { published: false; supersededBy: string };

/**
 * Records a verdict. `immutable` also writes the attempt's own result file,
 * which can only ever be written once. The current receipt is replaced only if
 * it does not belong to a newer attempt, via a temp file and an atomic rename.
 */
export async function publishVerdict(
  receiptPath: string,
  verdict: Verdict,
  { immutable }: { immutable: boolean },
): Promise<PublishOutcome> {
  const text = JSON.stringify(verdict, null, 2) + '\n';
  await mkdir(dirname(receiptPath), { recursive: true });
  if (immutable) {
    try {
      await writeFile(resultPath(receiptPath, verdict.attemptId), text, {
        flag: 'wx',
      });
    } catch (error) {
      if (isCode(error, ALREADY_EXISTS))
        throw new Error(`attempt ${verdict.attemptId} already has a result`);
      throw error;
    }
  }
  return withLock(receiptPath, async () => {
    const holder = await currentAttempt(receiptPath);
    if (holder && attemptOrder(holder, verdict.attemptId) > 0)
      return { published: false, supersededBy: holder } as const;
    const temp = `${receiptPath}.${verdict.attemptId}${TEMP_SUFFIX}`;
    await writeFile(temp, text);
    await rename(temp, receiptPath);
    return { published: true } as const;
  });
}
