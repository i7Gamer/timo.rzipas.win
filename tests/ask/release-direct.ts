// The one request a proxied release makes after the fault-injection proxy is
// gone: it goes to the site, which must reach the model host directly and say
// how many model calls the answer used. Anything less stays staging only.
import { MODEL_CALLS_HEADER } from '../../services/ask/server.ts';
import type { DirectRouteEvidence } from './receipt.ts';
import {
  browserIdentity,
  browserRequest,
  type BrowserResponse,
} from './transport.ts';

/** A question the packaged gate already requires the model to answer. */
export const DIRECT_QUESTION = 'Which project used Flask?';
const DIRECT_TIMEOUT_MS = 30_000;
const HTTP_OK = 200;

type Send = (
  options: Parameters<typeof browserRequest>[0],
) => Promise<BrowserResponse>;

/** Evidence from one direct request; null when there is nothing to prove. */
export async function directRouteRequest({
  httpUrl,
  host,
  send = browserRequest,
}: {
  httpUrl: string;
  host: string | null;
  send?: Send;
}): Promise<DirectRouteEvidence | null> {
  if (!host) return null;
  const origin = new URL(httpUrl).origin;
  const response = await send({
    transport: new URL(origin),
    identity: browserIdentity(origin),
    method: 'POST',
    body: JSON.stringify({ question: DIRECT_QUESTION, locale: 'en' }),
    timeoutMs: DIRECT_TIMEOUT_MS,
  });
  if (response.status !== HTTP_OK) return null;
  const header = response.headers[MODEL_CALLS_HEADER.toLowerCase()];
  const reported = Number(header);
  return {
    host,
    modelCalls:
      typeof header === 'string' && Number.isInteger(reported)
        ? reported
        : null,
  };
}
