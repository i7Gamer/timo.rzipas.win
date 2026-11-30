// Loopback fakes of the two runtime APIs. Used by the tests and by the
// --dry-run mode, so the whole harness can be exercised without a model.
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { LOOPBACK } from '../../../services/ask/local-profile.ts';
import { MODEL, MODEL_DIGEST } from '../../../services/ask/ollama.ts';

export type FakeMode =
  | 'ok'
  /** Never answers, as a stuck model would. */
  | 'hang'
  /** Answers with content that is not JSON. */
  | 'invalid-json'
  /** Answers with JSON that breaks the schema (slot outside the enum). */
  | 'schema-violation'
  | 'http-error'
  /** A body the translator cannot read (llama-server) or a non-JSON body. */
  | 'malformed'
  /** The reply was cut off by the output cap. */
  | 'truncated';

export interface FakeOptions {
  mode?: FakeMode;
  latencyMs?: number;
  /** Extra delay for the first request after the model was unloaded. */
  coldExtraMs?: number;
}

export interface FakeServer {
  origin: string;
  /** Parsed bodies of every chat request received. */
  requests: unknown[];
  options: Required<FakeOptions>;
  /** False after unload(); the next chat request pays coldExtraMs. */
  loaded: boolean;
  /** Makes the next chat request cold, as an unload or restart does. */
  unload(): void;
  close(): Promise<void>;
}

const NOT_JSON = 'not json{';
const BAD_SLOT = 99;
const FAKE_PS_MODEL = 'fake-resident';
const WORD = /[\p{L}\p{N}]{3,}/gu;

function readBody(request: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    let text = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => resolve(text));
    request.on('error', reject);
  });
}

const words = (text: string) =>
  new Set((text.toLowerCase().match(WORD) ?? []) as string[]);

/**
 * A stand-in for the model: picks the slot whose fact shares the most words
 * with the question, or no slot when none shares one.
 */
export function fakeDecision(messages: { content?: unknown }[]) {
  const last = messages[messages.length - 1]?.content;
  try {
    const { question, evidence } = JSON.parse(String(last)) as {
      question: string;
      evidence: { slot: number; facet: string; fact: string }[];
    };
    const asked = words(question);
    let best = { slot: 0, score: 0 };
    for (const { slot, facet, fact } of evidence) {
      const score = [...words(facet + ' ' + fact)].filter((word) =>
        asked.has(word),
      ).length;
      if (score > best.score) best = { slot, score };
    }
    return { slots: best.slot ? [best.slot] : [], incomplete: false };
  } catch {
    return { slots: [], incomplete: false };
  }
}

function content(mode: FakeMode, messages: { content?: unknown }[]) {
  if (mode === 'invalid-json') return NOT_JSON;
  if (mode === 'schema-violation')
    return JSON.stringify({ slots: [BAD_SLOT], incomplete: false });
  return JSON.stringify(fakeDecision(messages));
}

async function listen(server: Server) {
  server.listen(0, LOOPBACK);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`;
}

async function start(
  chatPath: string,
  reply: (
    mode: FakeMode,
    body: { messages: { content?: unknown }[] },
  ) => { status: number; body: unknown },
  extra: (
    request: IncomingMessage,
    response: ServerResponse,
    fake: FakeServer,
    body: string,
  ) => boolean,
  options: FakeOptions,
): Promise<FakeServer> {
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer(async (request, response) => {
    const text = request.method === 'POST' ? await readBody(request) : '';
    if (extra(request, response, fake, text)) return;
    if (request.method !== 'POST' || request.url !== chatPath) {
      response.writeHead(404).end();
      return;
    }
    const body = JSON.parse(text);
    fake.requests.push(body);
    const { mode, latencyMs, coldExtraMs } = fake.options;
    if (mode === 'hang') return;
    const delay = latencyMs + (fake.loaded ? 0 : coldExtraMs);
    fake.loaded = true;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (mode === 'http-error') {
      response.writeHead(500).end('boom');
      return;
    }
    const { status, body: out } = reply(mode, body);
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(typeof out === 'string' ? out : JSON.stringify(out));
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const fake: FakeServer = {
    origin: await listen(server),
    requests: [],
    options: {
      mode: options.mode ?? 'ok',
      latencyMs: options.latencyMs ?? 0,
      coldExtraMs: options.coldExtraMs ?? 0,
    },
    loaded: false,
    unload() {
      fake.loaded = false;
    },
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return fake;
}

const json = (response: ServerResponse, body: unknown) => {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
  return true;
};

/** Fake of Ollama: /api/chat, /api/tags, /api/ps and /api/generate. */
export function startFakeOllama(options: FakeOptions = {}) {
  return start(
    '/api/chat',
    (mode, { messages }) => ({
      status: 200,
      body:
        mode === 'malformed'
          ? NOT_JSON
          : {
              model: 'fake',
              done: true,
              done_reason: mode === 'truncated' ? 'length' : 'stop',
              message: { role: 'assistant', content: content(mode, messages) },
              total_duration: 1_000_000,
              load_duration: 0,
              prompt_eval_duration: 400_000,
              eval_duration: 500_000,
              prompt_eval_count: 100,
              eval_count: 10,
            },
    }),
    (request, response, fake, text) => {
      if (request.method === 'GET' && request.url === '/api/tags')
        return json(response, {
          models: [
            { name: MODEL, digest: MODEL_DIGEST },
            { name: 'qwen3:latest', digest: MODEL_DIGEST },
          ],
        });
      if (request.method === 'GET' && request.url === '/api/ps')
        return json(response, {
          models: fake.loaded ? [{ name: FAKE_PS_MODEL }] : [],
        });
      if (request.method === 'POST' && request.url === '/api/generate') {
        if (JSON.parse(text).keep_alive === 0) fake.unload();
        return json(response, { done: true });
      }
      return false;
    },
    options,
  );
}

/** Fake of llama-server: /v1/chat/completions and /health. */
export function startFakeLlamaServer(options: FakeOptions = {}) {
  return start(
    '/v1/chat/completions',
    (mode, { messages }) => ({
      status: 200,
      body:
        mode === 'malformed'
          ? { choices: [] }
          : {
              choices: [
                {
                  finish_reason: mode === 'truncated' ? 'length' : 'stop',
                  message: {
                    role: 'assistant',
                    content: content(mode, messages),
                  },
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 10 },
              timings: { prompt_ms: 0.4, predicted_ms: 0.5 },
            },
    }),
    (request, response) =>
      request.method === 'GET' && request.url === '/health'
        ? json(response, { status: 'ok' })
        : false,
    options,
  );
}
