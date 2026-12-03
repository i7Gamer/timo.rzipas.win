// How a release attempt publishes its verdict. Node built-ins only: the release
// entry point imports this before anything that could fail, so every attempt can
// leave a non-success record first.
//
// One bounded operation lease exists per STACK (the Compose project, else the
// origin, else the receipt directory), shared by every receipt path that names
// it. An attempt registers first and receives a monotonic generation; the random
// attempt ID is identity only. Only the latest, unexpired generation may update
// "current"; any other attempt keeps its own immutable result, rewritten so it
// can never read as a success or as current. The lock records and checks its
// holder, so a crashed or expired holder is detectable and reclaimable.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ATTEMPT_ID_BYTES = 4;
const TOKEN_BYTES = 8;
const STACK_HASH_CHARS = 16;
const LOCK_RETRY_MS = 10;
const LOCK_WAIT_MS = 10_000;
/** The critical section is tiny: a holder past this has stopped making progress. */
const LOCK_LEASE_MS = 30_000;
const MS_PER_MINUTE = 60_000;
/** Longest an evaluator phase child may live before the watchdog ends it. */
export const PHASE_LIFETIME_MS = 30 * MS_PER_MINUTE;
const LEASE_MARGIN_MS = 5 * MS_PER_MINUTE;
/** Longest an attempt may stay "running": both phases and some slack. */
export const ATTEMPT_LEASE_MS = 2 * PHASE_LIFETIME_MS + LEASE_MARGIN_MS;
const LEASE_DIR_ENV = 'ASK_RELEASE_LEASE_DIR';
const LOCK_DIR = 'lock';
const HOLDER_FILE = 'holder.json';
const STATE_FILE = 'state.json';
const TEMP_SUFFIX = '.tmp';
const ALREADY_EXISTS = 'EEXIST';
const NO_SUCH_PROCESS = 'ESRCH';
/** Codes that mean "someone else holds or is removing the lock right now". */
const CONTENDED = [ALREADY_EXISTS, 'EPERM', 'EACCES', 'EBUSY'];

/** A unique, path-safe ID. It is identity only; order comes from generations. */
export const newAttemptId = () =>
  `attempt-${new Date().toISOString().replace(/[-:.]/g, '')}-${randomBytes(ATTEMPT_ID_BYTES).toString('hex')}`;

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
  new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));

/** The time source of the lock wait; tests inject a virtual one. */
export interface LockClock {
  now: () => number;
  delay: (ms: number) => Promise<void>;
}
const REAL_CLOCK: LockClock = { now: () => Date.now(), delay };

/** What identifies the stack a release operates on. */
export function stackKey({
  project,
  origin,
  receiptPath,
}: {
  project?: string;
  origin?: string;
  receiptPath: string;
}) {
  if (project) return `project:${project}`;
  if (origin) return `origin:${origin}`;
  return `dir:${resolve(dirname(receiptPath))}`;
}

const leaseRoot = (env: Record<string, string | undefined> = process.env) =>
  env[LEASE_DIR_ENV] || join(tmpdir(), 'ask-release-leases');
const stackDirFor = (root: string, stack: string) =>
  join(
    root,
    createHash('sha256').update(stack).digest('hex').slice(0, STACK_HASH_CHARS),
  );

interface Holder {
  pid: number;
  token: string;
  expiresAt: number;
}
export type LockState = 'free' | 'held' | 'expired' | 'interrupted' | 'unknown';

const processAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isCode(error, NO_SUCH_PROCESS);
  }
};

const readHolder = (stackDir: string): Holder | null => {
  try {
    const parsed = JSON.parse(
      readFileSync(join(stackDir, LOCK_DIR, HOLDER_FILE), 'utf8'),
    ) as Partial<Holder>;
    return typeof parsed.pid === 'number' &&
      typeof parsed.token === 'string' &&
      typeof parsed.expiresAt === 'number'
      ? (parsed as Holder)
      : null;
  } catch {
    return null;
  }
};

/** Who holds the stack's lock, and whether that holder is still alive. */
export function inspectLock(
  stackDir: string,
  now: number = Date.now(),
): { state: LockState; holder: Holder | null } {
  let lockAge: number;
  try {
    lockAge = now - statSync(join(stackDir, LOCK_DIR)).mtimeMs;
  } catch {
    return { state: 'free', holder: null };
  }
  const holder = readHolder(stackDir);
  if (!holder)
    return { state: lockAge > LOCK_LEASE_MS ? 'expired' : 'unknown', holder };
  if (!processAlive(holder.pid)) return { state: 'interrupted', holder };
  return { state: holder.expiresAt < now ? 'expired' : 'held', holder };
}

/** Runs `action` holding the stack's owned, expiring lock. */
async function withStackLock<T>(
  stackDir: string,
  lockWaitMs: number,
  action: () => Promise<T>,
  clock: LockClock = REAL_CLOCK,
) {
  await mkdir(stackDir, { recursive: true });
  const lock = join(stackDir, LOCK_DIR);
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  const deadline = clock.now() + lockWaitMs;
  for (;;) {
    try {
      await mkdir(lock);
      await writeFile(
        join(lock, HOLDER_FILE),
        JSON.stringify({
          pid: process.pid,
          token,
          expiresAt: Date.now() + LOCK_LEASE_MS,
        } satisfies Holder),
      );
      break;
    } catch (error) {
      // Windows reports a lock directory that is being removed as EPERM.
      if (!CONTENDED.some((code) => isCode(error, code))) throw error;
      const { state, holder } = inspectLock(stackDir);
      if (state === 'interrupted' || state === 'expired') {
        // Move it aside first: only one reclaimer can win the rename.
        await rename(lock, `${lock}.reclaimed-${token}`).then(
          () =>
            rm(`${lock}.reclaimed-${token}`, { recursive: true, force: true }),
          () => undefined,
        );
      } else if (clock.now() > deadline) {
        throw new Error(
          `could not lock ${stackDir} for publishing: held by pid ${holder?.pid ?? 'unknown'}`,
        );
      } else await clock.delay(LOCK_RETRY_MS);
    }
  }
  try {
    return await action();
  } finally {
    // Only the holder that took the lock may remove it.
    if (readHolder(stackDir)?.token === token)
      await rm(lock, { recursive: true, force: true });
  }
}

interface AttemptRecord {
  attemptId: string;
  generation: number;
  expiresAt: number;
  finished: boolean;
}
interface StackState {
  generation: number;
  holder: AttemptRecord | null;
  receipts: string[];
}

async function readState(stackDir: string): Promise<StackState> {
  try {
    const parsed = JSON.parse(
      await readFile(join(stackDir, STATE_FILE), 'utf8'),
    ) as Partial<StackState>;
    return {
      generation: Number(parsed.generation) || 0,
      holder: parsed.holder ?? null,
      receipts: Array.isArray(parsed.receipts) ? parsed.receipts : [],
    };
  } catch {
    return { generation: 0, holder: null, receipts: [] };
  }
}

/** Writes through a temp file and an atomic rename. */
async function writeAtomic(path: string, text: string, tag: string) {
  const temp = `${path}.${tag}${TEMP_SUFFIX}`;
  await writeFile(temp, text);
  await rename(temp, path);
}
const toText = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

export interface Registration {
  stackDir: string;
  generation: number;
  attemptId: string;
}

/**
 * Registers an attempt on its stack before anything else happens: takes the next
 * generation, becomes the stack's current holder, and replaces EVERY known
 * receipt of the stack with its own pending, non-success verdict.
 */
export async function registerAttempt({
  stack,
  attemptId,
  receiptPath,
  leaseRoot: root = leaseRoot(),
  now = Date.now(),
  leaseMs = ATTEMPT_LEASE_MS,
  lockWaitMs = LOCK_WAIT_MS,
  lockClock,
}: {
  stack: string;
  attemptId: string;
  receiptPath: string;
  leaseRoot?: string;
  now?: number;
  leaseMs?: number;
  lockWaitMs?: number;
  lockClock?: LockClock;
}): Promise<Registration> {
  const stackDir = stackDirFor(root, stack);
  return withStackLock(
    stackDir,
    lockWaitMs,
    async () => {
      const state = await readState(stackDir);
      const previous = state.holder;
      const notes: string[] = [];
      if (previous && !previous.finished)
        notes.push(
          previous.expiresAt < now
            ? `attempt ${previous.attemptId} never finished (its lease expired); recovering`
            : `supersedes ${previous.attemptId}, which may still be running`,
        );
      const generation = state.generation + 1;
      const receipts = [...new Set([...state.receipts, receiptPath])];
      const pending = {
        ...pendingVerdict(attemptId),
        generation,
        ...(notes.length ? { notes } : {}),
      };
      for (const path of receipts) {
        mkdirSync(dirname(path), { recursive: true });
        await writeAtomic(path, toText(pending), attemptId);
      }
      await writeAtomic(
        join(stackDir, STATE_FILE),
        toText({
          generation,
          holder: {
            attemptId,
            generation,
            expiresAt: now + leaseMs,
            finished: false,
          },
          receipts,
        } satisfies StackState),
        attemptId,
      );
      return { stackDir, generation, attemptId };
    },
    lockClock,
  );
}

/** Only a success that is also the current attempt exits 0. */
export const exitCodeFor = (releasable: boolean, outcome: PublishOutcome) =>
  releasable && outcome.published ? 0 : 1;

export type PublishOutcome =
  | { published: true }
  | { published: false; reason: 'superseded'; supersededBy: string }
  | { published: false; reason: 'expired' };

/**
 * Records a verdict. `immutable` also writes the attempt's own result file,
 * which can only ever be written once. The current receipt is replaced only by
 * the latest, unexpired generation of its stack; any other attempt's result is
 * kept in its own file, rewritten so it never reads as a success.
 */
export async function publishVerdict(
  receiptPath: string,
  verdict: Verdict,
  {
    immutable,
    registration,
    now = Date.now(),
    lockWaitMs = LOCK_WAIT_MS,
    lockClock,
  }: {
    immutable: boolean;
    registration: Registration;
    now?: number;
    lockWaitMs?: number;
    lockClock?: LockClock;
  },
): Promise<PublishOutcome> {
  await mkdir(dirname(receiptPath), { recursive: true });
  return withStackLock(
    registration.stackDir,
    lockWaitMs,
    async () => {
      const state = await readState(registration.stackDir);
      const latest = state.holder;
      let outcome: PublishOutcome = { published: true };
      let stored: Verdict = { ...verdict, generation: registration.generation };
      if (!latest || latest.generation !== registration.generation) {
        const by = latest?.attemptId ?? 'a newer attempt';
        outcome = { published: false, reason: 'superseded', supersededBy: by };
        stored = {
          ...stored,
          releasable: false,
          superseded: true,
          blockers: [
            `attempt ${verdict.attemptId} was superseded by ${by}; this result is not current`,
            ...verdict.blockers,
          ],
        };
      } else if (latest.expiresAt < now) {
        outcome = { published: false, reason: 'expired' };
        stored = {
          ...stored,
          releasable: false,
          expired: true,
          blockers: [
            `attempt ${verdict.attemptId} lease expired before it finished; this result is not current`,
            ...verdict.blockers,
          ],
        };
      }
      if (immutable) {
        try {
          await writeFile(
            resultPath(receiptPath, verdict.attemptId),
            toText(stored),
            { flag: 'wx' },
          );
        } catch (error) {
          if (isCode(error, ALREADY_EXISTS))
            throw new Error(
              `attempt ${verdict.attemptId} already has a result`,
            );
          throw error;
        }
      }
      if (outcome.published) {
        await writeAtomic(receiptPath, toText(stored), verdict.attemptId);
        await writeAtomic(
          join(registration.stackDir, STATE_FILE),
          toText({
            ...state,
            holder: { ...latest!, finished: latest!.finished || immutable },
            receipts: [...new Set([...state.receipts, receiptPath])],
          } satisfies StackState),
          verdict.attemptId,
        );
      }
      return outcome;
    },
    lockClock,
  );
}
