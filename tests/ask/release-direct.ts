// The one proof a proxied release makes after the fault-injection proxy is
// gone. It goes to an explicitly configured direct stack (never the closed
// proxy's gateway), asks a control question the reviewed fallback cannot
// answer, and reads the frontend mode from the built pages. The receipt then
// judges the observations; anything less stays staging only.
import { MODEL_CALLS_HEADER } from '../../services/ask/server.ts';
import {
  DIRECT_CONTROL,
  type DirectProof,
  type DirectRouteEvidence,
} from './receipt.ts';
import { observeFrontend, type PageGet } from './site-pages.ts';
import {
  browserIdentity,
  browserRequest,
  type BrowserResponse,
} from './transport.ts';

/** The control question: the packaged gate already requires the model to answer. */
export const DIRECT_QUESTION = DIRECT_CONTROL.question;
const DIRECT_TIMEOUT_MS = 30_000;
const HTTP_OK = 200;

type Send = (
  options: Parameters<typeof browserRequest>[0],
) => Promise<BrowserResponse>;

/** The control answer's own words: status, the fact and the source it cites. */
function controlAnswer(text: string) {
  const none = { status: null, fact: null, source: null };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return none;
  }
  if (!body || typeof body !== 'object') return none;
  const { status, claims } = body as { status?: unknown; claims?: unknown };
  const list = Array.isArray(claims)
    ? claims.filter(
        (claim): claim is { id: string; sourceId?: unknown } =>
          Boolean(claim) && typeof (claim as { id?: unknown }).id === 'string',
      )
    : [];
  const claim =
    list.find(({ id }) => id === DIRECT_CONTROL.fact) ?? list[0] ?? null;
  return {
    status: typeof status === 'string' ? status : null,
    fact: claim?.id ?? null,
    source: typeof claim?.sourceId === 'string' ? claim.sourceId : null,
  };
}

/** Evidence from the direct stack; null when there is nothing to prove. */
export async function directRouteRequest({
  directUrl,
  directGatewayUrl,
  closedProxyUrl,
  directOrigin,
  publicOrigin,
  host,
  send = browserRequest,
  get,
  observeInstance,
}: {
  /** The explicitly configured direct stack's address; null = none. */
  directUrl: string | null;
  /** The gateway that stack is configured with (never the closed proxy). */
  directGatewayUrl: string | null;
  /** The gateway the closed fault-injection proxy served. */
  closedProxyUrl: string | null;
  /** The origin the request presents; default is the stack's own origin. */
  directOrigin?: string | null;
  /** The intended public origin recorded by the gate phase. */
  publicOrigin: string | null;
  host: string | null;
  send?: Send;
  get?: PageGet;
  /** The process that owns the model listener now; null = not observed. */
  observeInstance?: () => Promise<{ pid: number; startTime: string } | null>;
}): Promise<DirectRouteEvidence | null> {
  if (!host || !directUrl) return null;
  const transport = new URL(directUrl);
  const identity = browserIdentity(directOrigin ?? transport.origin);
  const response = await send({
    transport,
    identity,
    method: 'POST',
    body: JSON.stringify({ question: DIRECT_QUESTION, locale: 'en' }),
    timeoutMs: DIRECT_TIMEOUT_MS,
  });
  if (response.status !== HTTP_OK) return null;
  const header = response.headers[MODEL_CALLS_HEADER.toLowerCase()];
  const reported = Number(header);
  const modelCalls =
    typeof header === 'string' && Number.isInteger(reported) ? reported : null;
  const instance = (await observeInstance?.()) ?? null;
  const proof: DirectProof = {
    stack: {
      gatewayUrl: directGatewayUrl,
      closedProxyUrl,
      origin: identity.origin,
      host: identity.host,
      publicOrigin,
      publicHost: publicOrigin ? new URL(publicOrigin).host : null,
    },
    control: { ...controlAnswer(response.text), modelCalls },
    frontend: await observeFrontend({ origin: transport.origin, get }),
    instance: instance
      ? { pid: instance.pid, startTime: instance.startTime }
      : null,
    collector: 'live',
  };
  return { host, modelCalls, proof };
}
