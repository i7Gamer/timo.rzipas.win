import { corpusVersion } from '../../src/lib/ask/version.ts';
import type { RankFacts } from './granite.ts';
import {
  RANKER_PROBE_TIMEOUT_MS,
  RANKER_RETRY,
  RankerCorpusError,
  probeRankerCorpus,
  waitForRankerCorpus,
  type WaitOptions,
} from './ranker-check.ts';

/**
 * ASK_RANKER_URL: the origin of a Granite ranker service on a private network,
 * such as http://ask-ranker:4515. Plain http on purpose: the service is only
 * reachable on the internal compose network. Unset means no service.
 */
export function parseRankerUrl(value: string | undefined) {
  if (!value) return undefined;
  const fail = (why: string) =>
    new Error(`ASK_RANKER_URL must be http://host:port: ${why}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw fail('not a URL');
  }
  if (url.protocol !== 'http:') throw fail('only http is used');
  if (url.username || url.password) throw fail('no credentials');
  if (url.pathname !== '/' || url.search || url.hash)
    throw fail('give the origin only, without path, query or fragment');
  return url.origin;
}

export type RankerMode = 'none' | 'loopback' | 'service';

/**
 * Where the gateway's ranker comes from. A container has no loopback worker,
 * so only a configured service URL (checked against the corpus at startup,
 * see connectRanker) can give it one; everything else runs without a ranker.
 */
export function rankerMode(options: {
  container: boolean;
  graniteLocal: boolean;
  url: string | undefined;
}): RankerMode {
  const { container, graniteLocal, url } = options;
  if (graniteLocal && (container || url))
    throw new Error(
      'ASK_GRANITE=local needs a native gateway and no ranker service; set ASK_RANKER_URL for a container',
    );
  if (url) return 'service';
  return graniteLocal ? 'loopback' : 'none';
}

type Log = Pick<Console, 'log' | 'error'>;

export type RankerConnection = {
  /** The ranker to hand to the gateway; undefined once its corpus is refused. */
  rank: RankFacts | undefined;
  /** Settles when the background corpus check has finished (for tests and shutdown). */
  settled: Promise<void>;
};

/**
 * Startup check of a ranker service. One serving another catalogue is dropped
 * (every ranking would be rejected anyway). One that is not ready (down, 503,
 * 429, timeout, empty body) stays wired: each request already falls back to the
 * reviewed lexical path while it fails, and the corpus check is retried with
 * bounded backoff in the background, so it recovers without a gateway restart.
 * A mismatch found by a retry switches the ranker off from then on.
 */
export async function connectRanker(
  rank: RankFacts,
  log: Log,
  options: Pick<WaitOptions, 'sleep'> = {},
): Promise<RankerConnection> {
  const refuse = (reason: string) =>
    log.error(`Ask ranker refused: ${reason}. Running without the ranker.`);
  const first = await probeRankerCorpus(
    rank,
    AbortSignal.timeout(RANKER_PROBE_TIMEOUT_MS),
  );
  if (first.status === 'ok') {
    log.log(`Ask ranker service serves the current facts (${corpusVersion})`);
    return { rank, settled: Promise.resolve() };
  }
  if (first.status === 'mismatch') {
    refuse(first.reason);
    return { rank: undefined, settled: Promise.resolve() };
  }
  log.error(
    `Ask ranker not reachable yet: ${first.reason}. Using the lexical path until it answers.`,
  );
  let refused = false;
  const gated: RankFacts = async (...args) => (refused ? null : rank(...args));
  const settled = waitForRankerCorpus(rank, { ...options, first })
    .then(() =>
      log.log(`Ask ranker service serves the current facts (${corpusVersion})`),
    )
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof RankerCorpusError) {
        refused = true;
        refuse(reason);
      } else
        log.error(
          `Ask ranker still not reachable after ${RANKER_RETRY.attempts} checks, giving up checking: ${reason}`,
        );
    });
  return { rank: gated, settled };
}
