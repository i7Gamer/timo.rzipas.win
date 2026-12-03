// A ranker started before the facts changed reports an older corpus version.
// The gateway then rejects every ranking and quietly sends no evidence to the
// selector, so the gateway (at startup) and evaluations refuse such a ranker.
import { corpusVersion } from '../../src/lib/ask/version.ts';
import type { RankFacts } from './granite.ts';

const PROBE_QUESTION = 'Which project used Flask?';
const PROBE_FACT_ID = 'spotify-python';

/** The ranker did not answer: it may simply not be up yet. */
export class RankerUnavailableError extends Error {}
/** The ranker answered, but from another catalogue than this gateway's. */
export class RankerCorpusError extends Error {}

export async function assertRankerCorpus(rank: RankFacts, signal: AbortSignal) {
  let reply: unknown;
  try {
    reply = await rank(PROBE_QUESTION, 'en', [PROBE_FACT_ID], signal);
  } catch (error) {
    throw new RankerUnavailableError(
      `Granite ranker unavailable: ${String(error)}`,
    );
  }
  const version =
    reply && typeof reply === 'object' && 'corpusVersion' in reply
      ? reply.corpusVersion
      : undefined;
  if (version === undefined)
    throw new RankerCorpusError('Granite ranker returned no corpus version');
  if (version !== corpusVersion)
    throw new RankerCorpusError(
      `Granite ranker serves corpus ${String(version)}, but the facts are ${corpusVersion}; restart the ranker`,
    );
}
