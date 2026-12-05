import { readFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {
  exceedsQuestionLimit,
  sourceLink,
  summaryRequiresAllFacts,
  type AskResult,
} from '../../src/lib/ask/catalog.ts';
import { isChatHistory, isClaimIds } from '../../src/lib/ask/history.ts';
import {
  LOCAL_PETS_PATH,
  parseLocalPets,
  type LocalPets,
} from '../../src/lib/ask/local-pets.ts';
import {
  httpRanker,
  rankedCandidates,
  graniteRanker,
  withRescue,
  type RankFacts,
} from './granite.ts';
import {
  gitShaFromEnv,
  healthBody,
  HEALTH_PATH,
  type GatewayProfile,
  type RankerState,
  serveHealth,
} from './health.ts';
import { modelRuntime } from './llama.ts';
import { graniteLocal, localPorts, LOOPBACK } from './local-profile.ts';
import {
  parseSelectorTimeout,
  RELEASE_SELECTOR_TIMEOUT_MS,
} from './selector-timeout.ts';
import {
  connectRanker,
  loopbackRankerOrigin,
  NO_RANKER_ADDRESS,
  parseRankPort,
  parseRankerUrl,
  rankerMode,
} from './ranker-url.ts';
import {
  MODEL,
  selectWithOllama,
  summarizeWithOllama,
  warmSelector,
  WARMUP_TIMEOUT_MS,
  type SummarizeFacts,
} from './ollama.ts';
import {
  askModel,
  broadEvidencePool,
  poolCandidates,
  prepareBoundedQuestion,
  prepareQuestion,
  selectorCandidates,
  type SelectFacts,
} from './selection.ts';
import { isTopicCandidate } from '../../src/lib/ask/topics.ts';

const LOCAL_ORIGINS = [localPorts.en, localPorts.de].map(
  (port) => `http://${LOOPBACK}:${port}`,
);
const MAX_BYTES = 8 * 1024;
const MINUTE = 60_000;
const UPSTREAM_TIMEOUT = RELEASE_SELECTOR_TIMEOUT_MS;
const SUMMARY_TIMEOUT = 8_000;
const SELECTOR_SETTLE_MS = 350;
const SETTLE_DEADLINE_DIVISOR = 4;
const INFERENCE_LIMIT = 60;
/** Response header with the number of model calls the request made. */
export const MODEL_CALLS_HEADER = 'X-Ask-Model-Calls';
/** Response headers with the selector and the ranker/embedding calls, counted apart. */
export const SELECTOR_CALLS_HEADER = 'X-Ask-Selector-Calls';
export const RANKER_CALLS_HEADER = 'X-Ask-Ranker-Calls';
/** A question needs at most one selector call; more is a bug, not a retry. */
const MAX_SELECTOR_CALLS = 1;
const REQUESTS_PER_CLIENT_PER_MINUTE = 6;
/** Every client together: a few visitors at once, not a flood. */
const REQUESTS_PER_MINUTE_ALL_CLIENTS = 30;
const RETRIEVALS_PER_CLIENT_PER_MINUTE = 4;
const RETRIEVALS_PER_MINUTE_ALL_CLIENTS = 20;
/** Clients remembered by the per-client quota; the oldest is forgotten first. */
const MAX_TRACKED_CLIENTS = 1_000;
/** Questions waiting for the model; one more is refused at once. */
const MAX_QUEUED_REQUESTS = 3;
/** How long a request may wait for its turn, counted inside its own deadline. */
const MAX_QUEUE_WAIT_MS = 2_000;
const UNKNOWN_CLIENT = 'unknown';

/** The hourly inference quota was spent when the model was first needed. */
class InferenceQuotaError extends Error {
  // A plain field: the image runs this file with Node's type stripping, which
  // rejects TypeScript parameter properties.
  readonly wait: number;

  constructor(wait: number) {
    super('Inference quota spent');
    this.wait = wait;
  }
}

function reviewedSummary(
  fallback: AskResult,
  selection: unknown,
): AskResult | null {
  if (
    !selection ||
    typeof selection !== 'object' ||
    Object.keys(selection).length !== 1 ||
    !('ids' in selection) ||
    !Array.isArray(selection.ids)
  )
    return null;
  const ids: unknown[] = selection.ids;
  if (
    !ids.length ||
    ids.length > fallback.claims.length ||
    (summaryRequiresAllFacts(fallback.claims) &&
      ids.length !== fallback.claims.length) ||
    new Set(ids).size !== ids.length
  )
    return null;
  const claims = [];
  for (const id of ids) {
    const claim = fallback.claims.find((candidate) => candidate.id === id);
    if (!claim) return null;
    claims.push(claim);
  }
  const sources = [...new Set(claims.map(({ sourceId }) => sourceId))].map(
    (sourceId) => sourceLink(sourceId, fallback.locale),
  );
  if (sources.length !== fallback.sources.length) return null;
  return { ...fallback, mode: 'local', claims, sources };
}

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

/**
 * Counts one request's model calls: the first call charges the inference
 * quota, a question may make at most one selector call, ranker calls are
 * counted apart. `publish` reports the counts after every call.
 */
export function createCallCounter(
  charge: () => void,
  publish: (counts: { selector: number; ranker: number }) => void,
) {
  const counts = { selector: 0, ranker: 0 };
  let charged = false;
  return (kind: 'selector' | 'ranker') => {
    if (!charged) {
      charge();
      charged = true;
    }
    if (kind === 'selector') {
      if (counts.selector >= MAX_SELECTOR_CALLS)
        throw new Error('A question made a second selector call');
      counts.selector++;
    } else counts.ranker++;
    publish(counts);
  };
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

/** The time the deadline logic reads; tests replace it with a virtual one. */
export interface GatewayClock {
  /** Milliseconds on a clock that never runs backwards. */
  now(): number;
  /** Calls `fn` after `ms` and returns a function that cancels the call. */
  after(ms: number, fn: () => void): () => void;
}

const realClock: GatewayClock = {
  now: () => performance.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/** A signal that aborts after `ms` on `clock`; `cancel` drops the pending timer. */
function deadline(clock: GatewayClock, ms: number) {
  const controller = new AbortController();
  const expire = () =>
    controller.abort(new DOMException('The deadline passed', 'TimeoutError'));
  if (ms <= 0) {
    expire();
    return { signal: controller.signal, cancel: () => undefined };
  }
  return { signal: controller.signal, cancel: clock.after(ms, expire) };
}

/** Resolves after `ms` on `clock`, or rejects with the signal's reason. */
function sleep(clock: GatewayClock, ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cancel();
      reject(signal.reason);
    };
    const cancel = clock.after(ms, () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A first-in-first-out line for the single model: `enter` resolves true when
 * the caller has the slot, or false when the line is full or the wait ran out.
 * The caller must `leave` after using the slot.
 */
export function createTurnQueue(
  maxQueued: number,
  maxWaitMs: number,
  clock: GatewayClock = realClock,
) {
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
        cancelTimer();
        signal?.removeEventListener('abort', giveUp);
        resolve(true);
      };
      const giveUp = () => {
        cancelTimer();
        signal?.removeEventListener('abort', giveUp);
        const at = waiting.indexOf(turn);
        if (at >= 0) waiting.splice(at, 1);
        resolve(false);
      };
      const cancelTimer = clock.after(maxWaitMs, giveUp);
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
      (key) => !['question', 'locale', 'history', 'focusIds'].includes(key),
    )
  )
    throw 400;
  const { question, locale, history, focusIds } = value as {
    question?: unknown;
    locale?: unknown;
    history?: unknown;
    focusIds?: unknown;
  };
  if (typeof question !== 'string' || (locale !== 'en' && locale !== 'de'))
    throw 400;
  if (history !== undefined && !isChatHistory(history)) throw 400;
  if (focusIds !== undefined && !isClaimIds(focusIds)) throw 400;
  const trimmed = question.trim();
  if (!trimmed || exceedsQuestionLimit(trimmed) || !trimmed.isWellFormed())
    throw 400;
  return { question: trimmed, locale, history, focusIds } as const;
}

export function createGateway({
  select = selectWithOllama,
  summarize = process.env.ASK_SUMMARIES === 'on'
    ? summarizeWithOllama
    : undefined,
  rank,
  timeout,
  selectorTimeout = UPSTREAM_TIMEOUT,
  profile = 'native',
  rankerInfo = {
    kind: 'loopback',
    address: loopbackRankerOrigin(),
  },
  local = true,
  origins = LOCAL_ORIGINS,
  privatePets,
  warmup,
  trustProxy = process.env.ASK_TRUST_PROXY === 'on',
  clock = realClock,
}: {
  select?: SelectFacts;
  summarize?: SummarizeFacts;
  rank?: RankFacts;
  timeout?: number;
  selectorTimeout?: number;
  /** Reported by /health: how this gateway is deployed. */
  profile?: GatewayProfile;
  /**
   * Reported by /health when `rank` is set: the kind and address of the
   * ranker, and whether it is still in use (a late corpus mismatch switches
   * it off, see connectRanker). Read on every /health request.
   */
  rankerInfo?: {
    kind: Exclude<RankerState, 'none'>;
    address: string;
    active?: () => boolean;
  };
  local?: boolean;
  origins?: readonly string[];
  privatePets?: LocalPets;
  warmup?: (signal: AbortSignal) => Promise<void>;
  /** Tell clients apart by the proxy's X-Forwarded-For; only behind a proxy that sets it. */
  trustProxy?: boolean;
  /** Source of deadlines and waits; real time unless a test passes its own. */
  clock?: GatewayClock;
} = {}) {
  const health = () => {
    const using = rank && (rankerInfo.active?.() ?? true);
    return healthBody({
      gitSha: gitShaFromEnv(process.env),
      modelRuntime: modelRuntime(process.env),
      modelAlias: MODEL,
      selectorTimeoutMs: selectorTimeout,
      profile,
      ranker: using ? rankerInfo.kind : 'none',
      rankerAddress: using ? rankerInfo.address : NO_RANKER_ADDRESS,
    });
  };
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
  // Behind the container proxy every connection shares one address, so clients
  // are told apart only when the proxy is trusted to set X-Forwarded-For; the
  // table of identifiers is bounded either way.
  const checkClientQuota = clientQuota(REQUESTS_PER_CLIENT_PER_MINUTE, MINUTE);
  const checkAllClientsQuota = quota(REQUESTS_PER_MINUTE_ALL_CLIENTS, MINUTE);
  const clientOf = (request: IncomingMessage) =>
    (trustProxy && lastHop(request.headers['x-forwarded-for'])) ||
    request.socket.remoteAddress ||
    UNKNOWN_CLIENT;
  const checkRequestQuota = (request: IncomingMessage) =>
    checkClientQuota(clientOf(request)) || checkAllClientsQuota();
  const checkClientRetrievalQuota = clientQuota(
    RETRIEVALS_PER_CLIENT_PER_MINUTE,
    MINUTE,
  );
  const checkAllRetrievalQuota = quota(
    RETRIEVALS_PER_MINUTE_ALL_CLIENTS,
    MINUTE,
  );
  const checkModelQuota = quota(INFERENCE_LIMIT, 60 * MINUTE);
  const checkSummaryQuota = quota(INFERENCE_LIMIT, 60 * MINUTE);
  const line = createTurnQueue(MAX_QUEUED_REQUESTS, MAX_QUEUE_WAIT_MS, clock);
  let retryAt = 0;
  let settleUntil = 0;
  let failures = 0;

  const server = createServer(
    {
      headersTimeout: 5_000,
      requestTimeout: 5_000,
      connectionsCheckingInterval: 1_000,
    },
    async (request, response) => {
      if (request.url === HEALTH_PATH)
        return serveHealth(request, response, health());
      const asksLocalPets = request.url === LOCAL_PETS_PATH;
      if (request.url !== '/api/ask' && (!asksLocalPets || !privatePets))
        return fail(response, 404);
      if (request.method !== 'POST') return fail(response, 405);
      const origin = siteOrigins.get(request.headers.host ?? '');
      if (!origin || request.headers.origin !== origin) {
        return fail(response, 403);
      }
      if (
        request.headers['content-type']
          ?.split(';', 1)[0]
          .trim()
          .toLowerCase() !== 'application/json'
      ) {
        return fail(response, 415);
      }
      if (asksLocalPets && privatePets) {
        if (!LOCAL_ORIGINS.includes(origin)) return fail(response, 403);
        return reply(response, 200, privatePets);
      }
      // Model calls made for this request, readable by the evaluator.
      response.setHeader(MODEL_CALLS_HEADER, '0');
      response.setHeader(SELECTOR_CALLS_HEADER, '0');
      response.setHeader(RANKER_CALLS_HEADER, '0');
      const requestWait = checkRequestQuota(request);

      let input;
      try {
        input = await readQuestion(request);
      } catch (error) {
        return fail(response, error === 413 ? 413 : 400);
      }
      if (response.destroyed) return;
      const { question, locale, history, focusIds } = input;
      const bounded = prepareBoundedQuestion(
        question,
        locale,
        history,
        focusIds,
      );
      let prepared: ReturnType<typeof prepareQuestion> = bounded;
      const unavailable = (status: number, wait?: number) =>
        prepared.fallback.status === 'unknown'
          ? fail(response, status, wait)
          : reply(response, 200, prepared.fallback);
      if (requestWait) return unavailable(429, requestWait);
      if (
        !local ||
        (bounded.summary && !summarize) ||
        (!bounded.retrievalRequired &&
          !bounded.summary &&
          bounded.fallback.status !== 'unknown' &&
          !bounded.candidates.length)
      ) {
        return reply(response, 200, bounded.fallback);
      }
      if (bounded.retrievalRequired) {
        const retrievalWait =
          checkClientRetrievalQuota(clientOf(request)) ||
          checkAllRetrievalQuota();
        if (retrievalWait) return unavailable(429, retrievalWait);
        prepared = prepareQuestion(question, locale, history, focusIds);
      }
      const { fallback, candidates, semanticPool, allowBroadSearch } = prepared;
      if (!prepared.summary && clock.now() < retryAt) return unavailable(503);
      // The inference quota is charged when the model is first invoked, not
      // here: an abstention without evidence never reaches a model.
      const checkInference = prepared.summary
        ? checkSummaryQuota
        : checkModelQuota;
      const countModelCall = createCallCounter(
        () => {
          const wait = checkInference();
          if (wait) throw new InferenceQuotaError(wait);
        },
        ({ selector, ranker }) => {
          response.setHeader(MODEL_CALLS_HEADER, String(selector + ranker));
          response.setHeader(SELECTOR_CALLS_HEADER, String(selector));
          response.setHeader(RANKER_CALLS_HEADER, String(ranker));
        },
      );
      const meteredSelect: SelectFacts = (...args) => {
        // Mirrors selectWithOllama, which skips the model without evidence.
        const [, , evidence, , , clarifyAbout] = args;
        if (evidence.length || clarifyAbout) countModelCall('selector');
        return select(...args);
      };

      const disconnect = new AbortController();
      const onClose = () => disconnect.abort();
      response.once('close', onClose);
      const modelTimeout =
        timeout ?? (prepared.summary ? SUMMARY_TIMEOUT : selectorTimeout);
      // The wait for a turn is part of the deadline, not added to it.
      const requested = clock.now();
      if (!(await line.enter(disconnect.signal))) {
        response.off('close', onClose);
        return disconnect.signal.aborted ? undefined : unavailable(503);
      }
      const limit = deadline(
        clock,
        Math.max(0, modelTimeout - Math.floor(clock.now() - requested)),
      );
      const signal = AbortSignal.any([disconnect.signal, limit.signal]);
      const inferenceStarted = clock.now();
      try {
        if (
          prepared.summary &&
          summarize &&
          fallback.status === 'answer' &&
          fallback.claims.length
        ) {
          countModelCall('selector');
          const summary = reviewedSummary(
            fallback,
            await summarize(locale, fallback.claims, signal),
          );
          if (!summary || signal.aborted)
            throw new Error('Invalid summary result');
          return reply(response, 200, summary);
        }
        const settleTime = settleUntil - clock.now();
        if (settleTime > 0) await sleep(clock, settleTime, signal);
        const pool =
          allowBroadSearch && !semanticPool.length
            ? broadEvidencePool(question)
            : semanticPool;
        // Ranked facts join any broad topic candidates; without a ranker,
        // topic-scoped pools go to the selector directly.
        let selected;
        if (
          rank &&
          pool.length &&
          (!candidates.length || candidates.every(isTopicCandidate))
        ) {
          // rankedCandidates swallows ranker errors, so charge before it.
          countModelCall('ranker');
          selected = selectorCandidates(
            await rankedCandidates(rank, question, locale, pool, signal),
            candidates,
          );
        } else {
          selected = candidates.length
            ? selectorCandidates(undefined, candidates)
            : poolCandidates(semanticPool);
          // Weak strict hits get a bounded ranked rescue from their topics.
          const rescue = 'rescuePool' in prepared ? prepared.rescuePool : [];
          if (rank && candidates.length && rescue?.length) {
            rescue.forEach(() => countModelCall('ranker'));
            selected = await withRescue(
              rank,
              locale,
              candidates,
              rescue,
              signal,
            );
          }
        }
        const result = await askModel(
          meteredSelect,
          question,
          locale,
          selected,
          signal,
          history,
          prepared.compound,
          focusIds,
        );
        if (!result || signal.aborted)
          throw new Error('Invalid selector result');
        failures = 0;
        reply(
          response,
          200,
          result.status === 'unknown' && fallback.status !== 'unknown'
            ? fallback
            : result,
        );
      } catch (error) {
        if (disconnect.signal.aborted || response.destroyed) return;
        if (error instanceof InferenceQuotaError)
          return unavailable(429, error.wait);
        // The optional summary model can be unavailable while selection works.
        if (prepared.summary) return unavailable(503);
        if (process.env.ASK_TIMINGS === 'on') {
          console.log(
            JSON.stringify({
              event: 'ask-selector-failure',
              kind: signal.aborted ? 'deadline' : 'upstream',
              ms: Math.round(clock.now() - inferenceStarted),
            }),
          );
        }
        if (signal.aborted) {
          // One subsequent request can reserve the slot while Ollama unwinds.
          // The wait uses that request's existing deadline.
          settleUntil =
            clock.now() +
            Math.min(
              SELECTOR_SETTLE_MS,
              Math.floor(modelTimeout / SETTLE_DEADLINE_DIVISOR),
            );
        } else if (++failures >= 2) {
          retryAt = clock.now() + MINUTE;
        }
        unavailable(503);
      } finally {
        response.off('close', onClose);
        limit.cancel();
        line.leave();
      }
    },
  );
  if (local && warmup) {
    server.once('listening', async () => {
      await line.enter();
      try {
        await warmup(AbortSignal.timeout(WARMUP_TIMEOUT_MS));
        console.log('Ask chat ready');
      } catch {
        console.log(
          'Ask chat warm-up failed; reviewed answers remain available',
        );
      } finally {
        line.leave();
      }
    });
  }
  return server;
}

export { parseSelectorTimeout };

if (import.meta.main) {
  const { ASK_ORIGIN } = process.env;
  // The container has a private interface to nginx and shares Ollama's
  // loopback. The standalone preview binds directly to the host's loopback.
  const container = process.argv.includes('--container');
  if (container && !ASK_ORIGIN)
    throw new Error('Set ASK_ORIGIN to the site origin in container mode');
  const rankerUrl = parseRankerUrl(process.env.ASK_RANKER_URL);
  const mode = rankerMode({ container, graniteLocal, url: rankerUrl });
  const rankPort = parseRankPort(process.env.ASK_RANK_PORT, 'ASK_RANK_PORT');
  if (rankPort !== undefined && mode !== 'loopback')
    throw new Error(
      'ASK_RANK_PORT is for the native loopback ranker (ASK_GRANITE=local) only',
    );
  const service =
    mode === 'service' && rankerUrl
      ? await connectRanker(httpRanker(rankerUrl), console)
      : undefined;
  const rank =
    service?.rank ??
    (mode === 'loopback' ? graniteRanker(rankPort) : undefined);
  const rankerInfo =
    mode === 'service' && rankerUrl
      ? {
          kind: 'service' as const,
          address: rankerUrl,
          active: service?.active,
        }
      : { kind: 'loopback' as const, address: loopbackRankerOrigin(rankPort) };
  const configuredTimeout = parseSelectorTimeout(
    process.env.ASK_SELECTOR_TIMEOUT_MS,
  );
  const bind = container ? '0.0.0.0' : LOOPBACK;
  const privatePets =
    !container && !ASK_ORIGIN && graniteLocal
      ? await readFile(
          new URL('../../.local-ask/pets.json', import.meta.url),
          'utf8',
        )
          .then((text) => parseLocalPets(JSON.parse(text)))
          .catch(() => null)
      : null;
  createGateway({
    origins: ASK_ORIGIN ? [ASK_ORIGIN] : LOCAL_ORIGINS,
    rank,
    privatePets: privatePets ?? undefined,
    selectorTimeout: configuredTimeout,
    profile: container ? 'container' : 'native',
    rankerInfo,
    warmup: process.env.ASK_WARMUP === 'on' ? warmSelector : undefined,
  }).listen(localPorts.gateway, bind, () =>
    console.log('Ask gateway on http://' + bind + ':' + localPorts.gateway),
  );
}
