// A ranker started before the facts changed reports an older corpus version.
// The gateway then rejects every ranking and quietly sends no evidence to the
// selector, so the gateway (at startup) and evaluations refuse such a ranker.
// A ranker that merely is not ready (down, 503, 429, timeout, empty body) is a
// different case: it is retried, never mistaken for a wrong corpus.
import { setTimeout as delay } from 'node:timers/promises';
import { corpusVersion } from '../../src/lib/ask/version.ts';
import type { RankFacts } from './granite.ts';

const PROBE_QUESTION = 'Which project used Flask?';
const PROBE_FACT_ID = 'spotify-python';
/** Time one probe of the ranker may take. */
export const RANKER_PROBE_TIMEOUT_MS = 2_000;
/** Bounded exponential backoff between probes of a ranker that is not ready. */
export const RANKER_RETRY = { baseMs: 1_000, maxMs: 30_000, attempts: 10 };
const BACKOFF_FACTOR = 2;

/** The ranker did not answer properly: it may simply not be ready yet. */
export class RankerUnavailableError extends Error {}
/** The ranker answered, but from another catalogue than this gateway's. */
export class RankerCorpusError extends Error {}

export type RankerProbe =
  | { status: 'ok' }
  | { status: 'unavailable'; reason: string }
  | { status: 'mismatch'; reason: string };

/** Delay before probe `attempt + 1`, after `attempt` (0-based) failed. */
export function retryDelay(attempt: number) {
  return Math.min(
    RANKER_RETRY.maxMs,
    RANKER_RETRY.baseMs * BACKOFF_FACTOR ** attempt,
  );
}

/**
 * One probe of the ranker. Only a reply that names a different corpus is a
 * mismatch; every failure to get a usable reply is transient.
 */
export async function probeRankerCorpus(
  rank: RankFacts,
  signal: AbortSignal,
): Promise<RankerProbe> {
  let reply: unknown;
  try {
    reply = await rank(PROBE_QUESTION, 'en', [PROBE_FACT_ID], signal);
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `Granite ranker unavailable: ${String(error)}`,
    };
  }
  const version =
    reply && typeof reply === 'object' && 'corpusVersion' in reply
      ? reply.corpusVersion
      : undefined;
  if (version === undefined || version === null)
    return {
      status: 'unavailable',
      reason: 'Granite ranker returned no corpus version',
    };
  if (version !== corpusVersion)
    return {
      status: 'mismatch',
      reason: `Granite ranker serves corpus ${String(version)}, but the facts are ${corpusVersion}; restart the ranker`,
    };
  return { status: 'ok' };
}

function throwUnlessOk(probe: RankerProbe) {
  if (probe.status === 'mismatch') throw new RankerCorpusError(probe.reason);
  if (probe.status === 'unavailable')
    throw new RankerUnavailableError(probe.reason);
}

/** A single check; throws RankerUnavailableError or RankerCorpusError. */
export async function assertRankerCorpus(rank: RankFacts, signal: AbortSignal) {
  throwUnlessOk(await probeRankerCorpus(rank, signal));
}

export type WaitOptions = {
  sleep?: (ms: number) => Promise<unknown>;
  /** The result of an earlier probe, counted as the first attempt. */
  first?: RankerProbe;
  /** Called after each probe that found the ranker not ready. */
  onUnavailable?: (reason: string, attempt: number) => void;
};

/**
 * Probes until the ranker serves the current corpus. A mismatch is final and
 * throws RankerCorpusError at once; a ranker that is still not ready after the
 * bounded attempts throws RankerUnavailableError.
 */
export async function waitForRankerCorpus(
  rank: RankFacts,
  { sleep = (ms) => delay(ms), first, onUnavailable }: WaitOptions = {},
) {
  let probe: RankerProbe | undefined = first;
  for (let attempt = 0; attempt < RANKER_RETRY.attempts; attempt++) {
    if (attempt > 0) await sleep(retryDelay(attempt - 1));
    if (!probe || attempt > 0)
      probe = await probeRankerCorpus(
        rank,
        AbortSignal.timeout(RANKER_PROBE_TIMEOUT_MS),
      );
    if (probe.status !== 'unavailable') return throwUnlessOk(probe);
    onUnavailable?.(probe.reason, attempt);
  }
  throw new RankerUnavailableError(
    probe?.status === 'unavailable'
      ? probe.reason
      : 'Granite ranker unavailable',
  );
}
