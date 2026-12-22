// The gateway between the website and the model: checks who asks and how often,
// queues questions for the one model, and returns which reviewed facts answer.
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {
  exceedsQuestionLimit,
  isChatHistory,
} from '../../src/lib/ask/catalog.ts';
import { corpusVersion } from '../../src/lib/ask/version.ts';
import type { Answer } from './answer.ts';
import {
  gitShaFromEnv,
  healthBody,
  HEALTH_PATH,
  serveHealth,
} from './health.ts';
import { localPorts, LOOPBACK } from './local-profile.ts';
import { connectModel, WARMUP_TIMEOUT_MS } from './model.ts';

const LOCAL_ORIGINS = [localPorts.en, localPorts.de].map(
  (port) => `http://${LOOPBACK}:${port}`,
);
const MAX_BYTES = 16 * 1024;
const MINUTE = 60_000;
/** From accepting a question to its answer, the wait for a turn included. */
export const ANSWER_TIMEOUT_MS = 8_000;
/** A quick conversation, not a script. */
export const REQUESTS_PER_CLIENT_PER_MINUTE = 15;
/** Every client together: a few visitors at once, not a flood. */
const REQUESTS_PER_MINUTE_ALL_CLIENTS = 60;
/** Bounds what a flood from many addresses can cost the model machine. */
export const MODEL_CALLS_PER_HOUR = 600;
/** Clients remembered by the per-client quota; the oldest is forgotten first. */
const MAX_TRACKED_CLIENTS = 1_000;
/** Questions waiting for the model; one more is refused at once. */
const MAX_QUEUED_REQUESTS = 3;
const MAX_QUEUE_WAIT_MS = 3_000;
/** Failures in a row after which the model is left alone for a moment. */
const FAILURES_BEFORE_PAUSE = 2;
/** Short: while the model machine is off, one question per pause finds out. */
const PAUSE_MS = 15_000;
const UNKNOWN_CLIENT = 'unknown';

/**
 * Takes one slot of a sliding-window quota kept in `entries`. Returns 0 when
 * a slot was free, else the seconds until the oldest entry expires.
 */
function takeSlot(entries: number[], limit: number, window: number) {
  const now = Date.now();
  while (entries.length && entries[0] + window <= now) entries.shift();
  if (entries.length >= limit)
    return Math.ceil((entries[0] + window - now) / 1000);
  entries.push(now);
  return 0;
}

function quota(limit: number, window: number) {
  const entries: number[] = [];
  return () => takeSlot(entries, limit, window);
}

/**
 * The last address of an X-Forwarded-For chain: the one the trusted proxy
 * itself appended or wrote. Earlier entries are client-supplied and ignored.
 */
export function lastHop(header: string | string[] | undefined) {
  const hops = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  return hops.at(-1);
}

/** One quota per client, with a bounded table of client identifiers. */
function clientQuota(limit: number, window: number) {
  // Data, not functions, per client: a client-supplied key only selects a list.
  const clients = new Map<string, number[]>();
  return (client: string) => {
    let entries = clients.get(client);
    if (!entries) {
      if (clients.size >= MAX_TRACKED_CLIENTS)
        clients.delete(clients.keys().next().value!);
      entries = [];
      clients.set(client, entries);
    }
    return takeSlot(entries, limit, window);
  };
}

/**
 * A first-in-first-out line for the single model: `enter` resolves true when
 * the caller has the slot, or false when the line is full or the wait ran out.
 * The caller must `leave` after using the slot.
 */
export function createTurnQueue(maxQueued: number, maxWaitMs: number) {
  let busy = false;
  const waiting: (() => void)[] = [];
  const leave = () => {
    const next = waiting.shift();
    if (next) next();
    else busy = false;
  };
  const enter = (signal?: AbortSignal) => {
    if (!busy) {
      busy = true;
      return Promise.resolve(true);
    }
    if (waiting.length >= maxQueued) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const turn = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', giveUp);
        resolve(true);
      };
      const giveUp = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', giveUp);
        const at = waiting.indexOf(turn);
        if (at >= 0) waiting.splice(at, 1);
        resolve(false);
      };
      const timer = setTimeout(giveUp, maxWaitMs);
      signal?.addEventListener('abort', giveUp, { once: true });
      waiting.push(turn);
    });
  };
  return {
    enter,
    leave,
    get busy() {
      return busy;
    },
  };
}

function reply(response: ServerResponse, status: number, payload: object) {
  if (response.destroyed) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(payload));
}

function fail(response: ServerResponse, status: number, retryAfter = 0) {
  if (response.destroyed) return;
  if (retryAfter) response.setHeader('Retry-After', retryAfter);
  if (status === 405) response.setHeader('Allow', 'POST');
  if (status === 413) response.setHeader('Connection', 'close');
  reply(response, status, { error: status });
}

async function readQuestion(request: IncomingMessage) {
  if (Number(request.headers['content-length']) > MAX_BYTES) throw 413;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) throw 413;
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  );
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).some(
      (key) => !['question', 'locale', 'history'].includes(key),
    )
  )
    throw 400;
  const {
    question,
    locale,
    history = [],
  } = value as {
    question?: unknown;
    locale?: unknown;
    history?: unknown;
  };
  if (typeof question !== 'string' || (locale !== 'en' && locale !== 'de'))
    throw 400;
  if (!isChatHistory(history)) throw 400;
  const trimmed = question.trim();
  if (!trimmed || exceedsQuestionLimit(trimmed) || !trimmed.isWellFormed())
    throw 400;
  return { question: trimmed, locale, history } as const;
}

export interface GatewayOptions {
  answer: Answer;
  /** Reported by /health. */
  model?: { runtime: string; name: string };
  origins?: readonly string[];
  timeoutMs?: number;
  /** Tell clients apart by the proxy's X-Forwarded-For; only behind a proxy that sets it. */
  trustProxy?: boolean;
  warmUp?: (signal: AbortSignal) => Promise<void>;
}

export function createGateway({
  answer,
  model = { runtime: 'none', name: 'none' },
  origins = LOCAL_ORIGINS,
  timeoutMs = ANSWER_TIMEOUT_MS,
  trustProxy = false,
  warmUp,
}: GatewayOptions) {
  const siteOrigins = new Map(
    origins.map((origin) => {
      const site = new URL(origin);
      if (
        !['http:', 'https:'].includes(site.protocol) ||
        site.origin !== origin
      ) {
        throw new Error('Expected an exact HTTP or HTTPS site origin');
      }
      return [site.host, origin];
    }),
  );
  const checkClientQuota = clientQuota(REQUESTS_PER_CLIENT_PER_MINUTE, MINUTE);
  const checkAllClientsQuota = quota(REQUESTS_PER_MINUTE_ALL_CLIENTS, MINUTE);
  const checkModelQuota = quota(MODEL_CALLS_PER_HOUR, 60 * MINUTE);
  // Behind the container proxy every connection shares one address, so clients
  // are told apart only when the proxy is trusted to set X-Forwarded-For.
  const clientOf = (request: IncomingMessage) =>
    (trustProxy && lastHop(request.headers['x-forwarded-for'])) ||
    request.socket.remoteAddress ||
    UNKNOWN_CLIENT;
  const line = createTurnQueue(MAX_QUEUED_REQUESTS, MAX_QUEUE_WAIT_MS);
  let failures = 0;
  let pausedUntil = 0;

  const server = createServer(
    {
      headersTimeout: 5_000,
      requestTimeout: 5_000,
      connectionsCheckingInterval: 1_000,
    },
    async (request, response) => {
      if (request.url === HEALTH_PATH)
        return serveHealth(
          request,
          response,
          healthBody({
            gitSha: gitShaFromEnv(process.env),
            modelRuntime: model.runtime,
            model: model.name,
          }),
        );
      if (request.url !== '/api/ask') return fail(response, 404);
      if (request.method !== 'POST') return fail(response, 405);
      const origin = siteOrigins.get(request.headers.host ?? '');
      if (!origin || request.headers.origin !== origin)
        return fail(response, 403);
      const type = request.headers['content-type']?.split(';', 1)[0];
      if (type?.trim().toLowerCase() !== 'application/json')
        return fail(response, 415);
      // Before the body is read, so a flood of bad requests is limited too.
      const wait =
        checkClientQuota(clientOf(request)) || checkAllClientsQuota();

      let input;
      try {
        input = await readQuestion(request);
      } catch (error) {
        return fail(response, error === 413 ? 413 : 400);
      }
      if (response.destroyed) return;
      if (wait) return fail(response, 429, wait);
      if (Date.now() < pausedUntil) return fail(response, 503);

      const gone = new AbortController();
      const onClose = () => gone.abort();
      response.once('close', onClose);
      const signal = AbortSignal.any([
        gone.signal,
        AbortSignal.timeout(timeoutMs),
      ]);
      if (!(await line.enter(signal))) {
        response.off('close', onClose);
        return fail(response, 503);
      }
      try {
        // The model may have failed for the question before this one.
        if (Date.now() < pausedUntil) return fail(response, 503);
        const modelWait = checkModelQuota();
        if (modelWait) return fail(response, 429, modelWait);
        const { question, locale, history } = input;
        const { status, facts } = await answer(
          question,
          locale,
          history,
          signal,
        );
        failures = 0;
        reply(response, 200, { status, factIds: facts, corpusVersion });
      } catch (error) {
        // A visitor who left says nothing about the model.
        if (gone.signal.aborted) return;
        console.error(
          JSON.stringify({
            event: 'ask-model-failure',
            reason: signal.aborted ? 'deadline' : (error as Error).message,
          }),
        );
        if (++failures >= FAILURES_BEFORE_PAUSE)
          pausedUntil = Date.now() + PAUSE_MS;
        fail(response, 503);
      } finally {
        response.off('close', onClose);
        line.leave();
      }
    },
  );
  if (warmUp) {
    server.once('listening', async () => {
      await line.enter();
      try {
        await warmUp(AbortSignal.timeout(WARMUP_TIMEOUT_MS));
        console.log('Ask chat ready');
      } catch {
        console.log('Ask warm-up failed; the first questions may be slow');
      } finally {
        line.leave();
      }
    });
  }
  return server;
}

if (import.meta.main) {
  const { ASK_ORIGIN, ASK_TRUST_PROXY, ASK_WARMUP } = process.env;
  // In a container only nginx reaches the gateway; the standalone preview
  // binds to the host's loopback.
  const container = process.argv.includes('--container');
  if (container && !ASK_ORIGIN)
    throw new Error('Set ASK_ORIGIN to the site origin in container mode');
  const model = connectModel(process.env);
  const bind = container ? '0.0.0.0' : LOOPBACK;
  createGateway({
    answer: model.answer,
    model,
    origins: ASK_ORIGIN ? [ASK_ORIGIN] : LOCAL_ORIGINS,
    trustProxy: ASK_TRUST_PROXY === 'on',
    warmUp: ASK_WARMUP === 'on' ? model.warmUp : undefined,
  }).listen(localPorts.gateway, bind, () =>
    console.log(`Ask gateway on http://${bind}:${localPorts.gateway}`),
  );
}
