// The evaluator's transport (how it reaches the candidate, e.g. a loopback
// port) is separate from the browser identity (the Host and Origin a visitor's
// browser sends, which the gateway checks). The identity comes from the
// candidate's own trusted configuration (ASK_ORIGIN), never from loosening the
// gateway's origin check.
import { request } from 'node:http';
import { wholeBudgetMs } from './budget.ts';

const ORIGIN_VARIABLE = 'ASK_ORIGIN';
const ORIGIN_LINE = new RegExp(`^${ORIGIN_VARIABLE}=(.*)$`, 'm');
const HTTP_PROTOCOLS = ['http:', 'https:'];

export interface BrowserIdentity {
  host: string;
  origin: string;
}

export interface BrowserResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

/** The Host and Origin a browser on `origin` sends. */
export function browserIdentity(origin: string): BrowserIdentity {
  return { host: new URL(origin).host, origin };
}

/** The exact HTTP(S) origin a `printenv` output sets ASK_ORIGIN to, or null. */
export function publicOrigin(printenv: string): string | null {
  const value = ORIGIN_LINE.exec(printenv)?.[1]?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return HTTP_PROTOCOLS.includes(url.protocol) && url.origin === value
      ? value
      : null;
  } catch {
    return null;
  }
}

/** The candidate's configured origin, else the transport origin itself. */
export function identityFromEnvironment(
  transportOrigin: string,
  printenv: string | null,
): BrowserIdentity {
  return browserIdentity(
    (printenv && publicOrigin(printenv)) || transportOrigin,
  );
}

/**
 * One request over `transport` that presents `identity`. node:http is used
 * because fetch ignores a custom Host header.
 */
export function browserRequest({
  transport,
  identity,
  method,
  body,
  timeoutMs,
  path = '/api/ask',
  headers = {},
}: {
  transport: URL;
  identity: BrowserIdentity;
  method: string;
  body: string;
  timeoutMs: number;
  path?: string;
  /** Extra request headers (e.g. Accept-Language); never Host or Origin. */
  headers?: Record<string, string>;
}): Promise<BrowserResponse> {
  return new Promise((resolve, reject) => {
    const timeout = wholeBudgetMs(timeoutMs);
    if (timeout === null)
      return reject(new Error(`the ${timeoutMs} ms budget is spent`));
    const req = request(
      {
        host: transport.hostname,
        port: transport.port,
        path,
        method,
        signal: AbortSignal.timeout(timeout),
        headers: {
          ...headers,
          Host: identity.host,
          Origin: identity.origin,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk) => (text += chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text,
          }),
        );
        response.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
