// What the gateway reports about itself, for the release checklist: which
// build, which corpus and which model. Public by design, so it never carries a
// secret or credential. The ranker's address is an internal origin (a service
// name or the loopback port), given so a release run can confirm it scored
// through the same ranker.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { corpusVersion } from '../../src/lib/ask/version.ts';

export const HEALTH_PATH = '/api/ask/health';
export const UNKNOWN_SHA = 'unknown';
/** The build argument's environment variable. */
const SHA_VARIABLE = 'ASK_GIT_SHA';
const MIN_SHA_LENGTH = 7;
const MAX_SHA_LENGTH = 64;
const HEX = /^[0-9a-f]+$/i;
const HTTP_NOT_ALLOWED = 405;

/** The commit the image was built from, or "unknown" when not a hex SHA. */
export function gitShaFromEnv(env: Record<string, string | undefined>) {
  const value = env[SHA_VARIABLE]?.trim() ?? '';
  return value.length >= MIN_SHA_LENGTH &&
    value.length <= MAX_SHA_LENGTH &&
    HEX.test(value)
    ? value
    : UNKNOWN_SHA;
}

/** Which deployment shape the gateway runs in. */
export type GatewayProfile = 'native' | 'container';
/** The ranker the gateway actually uses: a service, the loopback worker, or none. */
export type RankerState = 'service' | 'loopback' | 'none';

export function healthBody(identity: {
  gitSha: string;
  modelRuntime: string;
  modelAlias: string;
  /** The selector deadline in force, in ms. */
  selectorTimeoutMs: number;
  profile: GatewayProfile;
  ranker: RankerState;
  /** Where that ranker is reached; "none" without one. */
  rankerAddress: string;
}) {
  return { ...identity, corpusVersion };
}

/** Answers GET and HEAD with the body; anything else is refused. */
export function serveHealth(
  request: IncomingMessage,
  response: ServerResponse,
  body: ReturnType<typeof healthBody>,
) {
  const readOnly = request.method === 'GET' || request.method === 'HEAD';
  response.writeHead(readOnly ? 200 : HTTP_NOT_ALLOWED, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(readOnly ? {} : { Allow: 'GET, HEAD' }),
  });
  response.end(
    request.method === 'HEAD'
      ? undefined
      : JSON.stringify(readOnly ? body : { error: HTTP_NOT_ALLOWED }),
  );
}
