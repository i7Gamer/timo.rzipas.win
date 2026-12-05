import { corpusVersion } from '../../src/lib/ask/version.ts';
import { DEFAULT_RANK_PORT, type RankFacts } from './granite.ts';
import { LOOPBACK } from './local-profile.ts';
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

const MAX_TCP_PORT = 65_535;
const DIGITS = /^\d{1,5}$/;
/** What /health and the evaluator's identity say when there is no ranker. */
export const NO_RANKER_ADDRESS = 'none';

/**
 * A TCP port for the loopback ranker worker (ASK_RANK_PORT, --rank-port);
 * undefined falls back to the worker's default.
 */
export function parseRankPort(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  const port = DIGITS.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > MAX_TCP_PORT)
    throw new Error(`${name} must be a TCP port from 1 to ${MAX_TCP_PORT}`);
  return port;
}

/** The loopback worker's origin on `port` (default port when unset). */
export const loopbackRankerOrigin = (port = DEFAULT_RANK_PORT) =>
  `http://${LOOPBACK}:${port}`;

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
  /**
   * Whether the ranker is still in use: false once its corpus was refused,
   * at startup or by a later check. Read at the moment it is needed.
   */
  active: () => boolean;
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
    return { rank, active: () => true, settled: Promise.resolve() };
  }
  if (first.status === 'mismatch') {
    refuse(first.reason);
    return { rank: undefined, active: () => false, settled: Promise.resolve() };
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
  return { rank: gated, active: () => !refused, settled };
}
