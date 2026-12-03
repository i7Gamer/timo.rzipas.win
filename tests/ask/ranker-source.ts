import {
  graniteRanker,
  httpRanker,
  type RankFacts,
} from '../../services/ask/granite.ts';
import { parseRankerUrl, rankerMode } from '../../services/ask/ranker-url.ts';

type Factories = {
  http: typeof httpRanker;
  local: typeof graniteRanker;
};

/**
 * The ranker the evaluator scores with: a ranker service named by
 * ASK_RANKER_URL (a containerised run), else the loopback worker. The service
 * has its own address, so --rank-port cannot be combined with it.
 */
export function chooseEvaluatorRanker(
  options: {
    url: string | undefined;
    graniteLocal: boolean;
    rankPort: number | undefined;
  },
  make: Factories = { http: httpRanker, local: graniteRanker },
): RankFacts {
  const url = parseRankerUrl(options.url);
  if (url && options.rankPort !== undefined)
    throw new Error('--rank-port cannot be combined with ASK_RANKER_URL');
  const mode = rankerMode({
    container: false,
    graniteLocal: options.graniteLocal,
    url,
  });
  return mode === 'service' && url
    ? make.http(url)
    : make.local(options.rankPort);
}
