import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Answer } from '../../../services/ask/answer';
import {
  createTurnQueue,
  lastHop,
  MODEL_CALLS_PER_HOUR,
  REQUESTS_PER_CLIENT_PER_MINUTE,
} from '../../../services/ask/server';
import { facts, MAX_QUESTION, validateResult } from './catalog';
import {
  answerFlask,
  ORIGIN,
  QUESTION,
  send,
  startGateway,
  stopGateways,
} from './gateway-client';
import { corpusVersion } from './version';

const WAIT_MS = 50;
const FIRST_CLIENT = '203.0.113.1';
const SECOND_CLIENT = '203.0.113.2';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await stopGateways();
});

/** An answer that waits until it is released, or until its signal aborts. */
function heldAnswer() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const answer = vi.fn<Answer>(async (question, locale, history, signal) => {
    await Promise.race([
      gate,
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
    ]);
    return answerFlask(question, locale, history, signal);
  });
  return { answer, release };
}

describe('createTurnQueue', () => {
  it('serves the first caller at once and the rest in order', async () => {
    const queue = createTurnQueue(2, WAIT_MS * 20);
    const order: number[] = [];
    expect(await queue.enter()).toBe(true);
    const second = queue.enter().then(() => order.push(2));
    const third = queue.enter().then(() => order.push(3));
    queue.leave();
    await second;
    queue.leave();
    await third;
    expect(order).toEqual([2, 3]);
    queue.leave();
    expect(queue.busy).toBe(false);
  });

  it('refuses a caller when the line is full', async () => {
    const queue = createTurnQueue(1, WAIT_MS * 20);
    await queue.enter();
    const waiting = queue.enter();
    expect(await queue.enter()).toBe(false);
    queue.leave();
    expect(await waiting).toBe(true);
  });

  it('gives up after the wait limit and frees the place', async () => {
    const queue = createTurnQueue(1, WAIT_MS);
    await queue.enter();
    expect(await queue.enter()).toBe(false);
    queue.leave();
    expect(queue.busy).toBe(false);
  });

  it('leaves the line when the caller disconnects', async () => {
    const queue = createTurnQueue(1, WAIT_MS * 20);
    await queue.enter();
    const gone = new AbortController();
    const waiting = queue.enter(gone.signal);
    gone.abort();
    expect(await waiting).toBe(false);
    queue.leave();
    expect(queue.busy).toBe(false);
  });
});

describe('an answered question', () => {
  it('returns fact ids the page accepts, and no text', async () => {
    const port = await startGateway();
    const { status, headers, body } = await send(port);
    expect(status).toBe(200);
    expect(headers['cache-control']).toBe('no-store');
    expect(body).toEqual({
      status: 'answer',
      factIds: ['spotify-overview'],
      corpusVersion,
    });
    expect(validateResult(body, corpusVersion)).toEqual(body);
  });

  it('passes the question, language and earlier turns to the model', async () => {
    const answer = vi.fn(answerFlask);
    const port = await startGateway({ answer });
    const history = [{ question: 'What is Tutto?', factIds: [facts[0].id] }];
    await send(port, {
      body: { question: `  ${QUESTION} `, locale: 'de', history },
    });
    expect(answer).toHaveBeenCalledExactlyOnceWith(
      QUESTION,
      'de',
      history,
      expect.any(AbortSignal),
    );
  });
});

describe('a refused request', () => {
  const valid = { question: QUESTION, locale: 'en' };
  it.each([
    ['another path', { path: '/api/ask/' }, 404],
    ['another method', { method: 'GET' }, 405],
    ['a foreign origin', { headers: { Origin: 'https://example.org' } }, 403],
    ['a foreign host', { headers: { Host: 'example.org' } }, 403],
    ['a form', { headers: { 'Content-Type': 'text/plain' } }, 415],
    ['no JSON', { body: '{' }, 400],
    ['an empty question', { body: { ...valid, question: ' ' } }, 400],
    [
      'a long question',
      { body: { ...valid, question: 'a'.repeat(MAX_QUESTION + 1) } },
      400,
    ],
    ['an unknown language', { body: { ...valid, locale: 'fr' } }, 400],
    ['another field', { body: { ...valid, model: 'x' } }, 400],
    [
      'an invented history',
      { body: { ...valid, history: [{ question: 'x', factIds: ['y'] }] } },
      400,
    ],
    ['too much text', { body: 'x'.repeat(20_000) }, 413],
  ])('%s', async (_, request, status) => {
    const answer = vi.fn(answerFlask);
    const port = await startGateway({ answer });
    expect((await send(port, request)).status).toBe(status);
    expect(answer).not.toHaveBeenCalled();
  });

  it('serves only exact site origins', async () => {
    for (const origin of [`${ORIGIN}/`, 'ftp://example.org'])
      await expect(startGateway({ origins: [origin] })).rejects.toThrow(
        /origin/,
      );
  });
});

describe('several visitors', () => {
  it('answers a second question after the first', async () => {
    const { answer, release } = heldAnswer();
    const port = await startGateway({ answer });
    const both = [send(port), send(port)];
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    release();
    expect((await Promise.all(both)).map(({ status }) => status)).toEqual([
      200, 200,
    ]);
  });

  it('refuses one more than the line holds, and serves the rest', async () => {
    const { answer, release } = heldAnswer();
    const port = await startGateway({ answer });
    const sent = Array.from({ length: 5 }, () => send(port));
    expect((await Promise.race(sent)).status).toBe(503);
    release();
    expect(
      (await Promise.all(sent)).map(({ status }) => status).sort(),
    ).toEqual([200, 200, 200, 200, 503]);
  });

  it('limits each client behind a trusted proxy on its own', async () => {
    const port = await startGateway({ trustProxy: true });
    const from = async (client: string) =>
      (await send(port, { headers: { 'X-Forwarded-For': client } })).status;
    // A forged first entry picks no bucket: only the proxy's last hop counts.
    for (let sent = 0; sent < REQUESTS_PER_CLIENT_PER_MINUTE; sent++)
      expect(await from(`198.51.100.${sent}, ${FIRST_CLIENT}`)).toBe(200);
    expect(await from(FIRST_CLIENT)).toBe(429);
    expect(await from(SECOND_CLIENT)).toBe(200);
  });

  it('ignores X-Forwarded-For unless the proxy is trusted', async () => {
    const port = await startGateway();
    for (let sent = 0; sent < REQUESTS_PER_CLIENT_PER_MINUTE; sent++)
      await send(port, {
        headers: { 'X-Forwarded-For': `198.51.100.${sent}` },
      });
    const refused = await send(port, {
      headers: { 'X-Forwarded-For': SECOND_CLIENT },
    });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('bounds the model calls of an hour across all clients', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const port = await startGateway({ trustProxy: true });
    const minute = 60_000;
    let answered = 0;
    let status = 200;
    for (let sent = 0; status === 200; sent++) {
      if (sent % 50 === 0) vi.advanceTimersByTime(minute);
      status = (
        await send(port, {
          headers: { 'X-Forwarded-For': `203.0.113.${sent % 200}` },
        })
      ).status;
      if (status === 200) answered++;
    }
    expect(status).toBe(429);
    expect(answered).toBe(MODEL_CALLS_PER_HOUR);
  });
});

describe('a model that does not answer', () => {
  const failing = () =>
    vi.fn<Answer>(async () => {
      throw new Error('fetch failed');
    });

  it('ends at the deadline and frees the line', async () => {
    const { answer, release } = heldAnswer();
    const port = await startGateway({ answer, timeoutMs: WAIT_MS });
    expect((await send(port)).status).toBe(503);
    release();
    expect((await send(port)).status).toBe(200);
  });

  it('is left alone for a moment after two failures, then tried again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const answer = failing();
    const port = await startGateway({ answer });
    for (let sent = 0; sent < 4; sent++)
      expect((await send(port)).status).toBe(503);
    expect(answer).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(15_000);
    answer.mockImplementation(answerFlask);
    expect((await send(port)).status).toBe(200);
  });

  it('logs the reason but never the question', async () => {
    const port = await startGateway({ answer: failing() });
    await send(port);
    const log = vi.mocked(console.error).mock.calls.flat().join(' ');
    expect(log).toContain('fetch failed');
    expect(log).not.toContain('Flask');
  });

  it('is not blamed for a visitor who left', async () => {
    const { answer, release } = heldAnswer();
    const port = await startGateway({ answer });
    for (let left = 0; left < 3; left++) {
      const gone = new AbortController();
      const request = send(port, { signal: gone.signal }).catch(() => 'left');
      await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(left + 1));
      gone.abort();
      expect(await request).toBe('left');
    }
    release();
    expect((await send(port)).status).toBe(200);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('warm-up', () => {
  it('holds the line, and a failure does not stop the gateway', async () => {
    let finish!: () => void;
    const warmUp = () =>
      new Promise<void>((_, reject) => (finish = () => reject(new Error('x'))));
    const answer = vi.fn(answerFlask);
    const port = await startGateway({ answer, warmUp });
    const waiting = send(port);
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    expect(answer).not.toHaveBeenCalled();
    finish();
    expect((await waiting).status).toBe(200);
  });
});

describe('lastHop', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['203.0.113.1', '203.0.113.1'],
    ['1.1.1.1, 203.0.113.1 ', '203.0.113.1'],
    [['1.1.1.1', '2.2.2.2, 203.0.113.1'], '203.0.113.1'],
  ])('%j -> %s', (header, expected) => {
    expect(lastHop(header)).toBe(expected);
  });
});
