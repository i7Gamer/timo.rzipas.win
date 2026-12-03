import { corpusVersion } from '../../src/lib/ask/version.ts';
import type { RankFacts } from './granite.ts';
import { RankerCorpusError, assertRankerCorpus } from './ranker-check.ts';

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

/**
 * Startup check of a ranker service. One serving another catalogue is dropped
 * (every ranking would be rejected anyway); an unreachable one is kept, since
 * it may start after the gateway, and each request already falls back to the
 * reviewed lexical path when it fails.
 */
export async function connectRanker(
  rank: RankFacts,
  log: Log,
  signal: AbortSignal,
): Promise<RankFacts | undefined> {
  try {
    await assertRankerCorpus(rank, signal);
    log.log(`Ask ranker service serves the current facts (${corpusVersion})`);
    return rank;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof RankerCorpusError) {
      log.error(`Ask ranker refused: ${reason}. Running without the ranker.`);
      return undefined;
    }
    log.error(
      `Ask ranker not reachable yet: ${reason}. Using the lexical path until it answers.`,
    );
    return rank;
  }
}
