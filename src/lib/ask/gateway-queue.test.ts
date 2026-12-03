import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCallCounter,
  createGateway,
  createTurnQueue,
  lastHop,
} from '../../../services/ask/server';

const ORIGIN = 'http://127.0.0.1:4511';
const WAIT_MS = 50;
const MAX_QUEUED = 2;
const PER_CLIENT_PER_MINUTE = 4;
const modelQuestion = 'Where did Timo use Python and Flask?';
const FIRST_CLIENT = '203.0.113.1';
const SECOND_CLIENT = '203.0.113.2';

describe('createTurnQueue', () => {
  it('serves the first caller at once and the rest in order', async () => {
    const queue = createTurnQueue(MAX_QUEUED, WAIT_MS * 20);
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

let gateway: Server | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  if (gateway)
    await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  gateway = undefined;
});

async function open(options: Parameters<typeof createGateway>[0]) {
  gateway = createGateway(options);
  await new Promise<void>((resolve) =>
    gateway!.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return address.port;
}

function send(port: number, client?: string) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/ask',
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4511',
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          ...(client ? { 'X-Forwarded-For': client } : {}),
        },
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    ).on('error', reject);
    req.end(JSON.stringify({ question: modelQuestion, locale: 'en' }));
  });
}

describe('gateway concurrency', () => {
  it('queues a second request behind the first instead of refusing it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const select = vi.fn(async () => {
      await gate;
      return { status: 'answer' as const, slots: [1] };
    });
    const port = await open({ select });
    const first = send(port);
    const second = send(port);
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    expect(select).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toBe(200);
    expect(await second).toBe(200);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it('applies the request quota per client behind a trusted proxy', async () => {
    const select = vi.fn(async () => ({
      status: 'answer' as const,
      slots: [1],
    }));
    const port = await open({ select, trustProxy: true });
    for (let sent = 0; sent < PER_CLIENT_PER_MINUTE; sent++)
      expect(await send(port, FIRST_CLIENT)).toBe(200);
    expect(await send(port, FIRST_CLIENT)).toBe(429);
    expect(await send(port, SECOND_CLIENT)).toBe(200);
  });

  it('ignores X-Forwarded-For unless the proxy is trusted', async () => {
    const select = vi.fn(async () => ({
      status: 'answer' as const,
      slots: [1],
    }));
    const port = await open({ select, trustProxy: false });
    for (let sent = 0; sent < PER_CLIENT_PER_MINUTE; sent++)
      expect(await send(port, `198.51.100.${sent}`)).toBe(200);
    expect(await send(port, SECOND_CLIENT)).toBe(429);
  });
});

describe('spoofed X-Forwarded-For', () => {
  it('cannot pick its bucket: only the proxy-written last hop counts', async () => {
    const select = vi.fn(async () => ({
      status: 'answer' as const,
      slots: [1],
    }));
    const port = await open({ select, trustProxy: true });
    for (let sent = 0; sent < PER_CLIENT_PER_MINUTE; sent++)
      expect(await send(port, `198.51.100.${sent}, ${FIRST_CLIENT}`)).toBe(200);
    // A fresh forged first entry, same proxy-written last hop: same bucket.
    expect(await send(port, `192.0.2.99, ${FIRST_CLIENT}`)).toBe(429);
    expect(await send(port, SECOND_CLIENT)).toBe(200);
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

describe('createCallCounter', () => {
  const quotaError = new Error('quota');
  it('charges once, counts kinds apart and publishes every call', () => {
    const charge = vi.fn();
    const publish = vi.fn();
    const count = createCallCounter(charge, publish);
    count('ranker');
    count('ranker');
    count('selector');
    expect(charge).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenLastCalledWith({ selector: 1, ranker: 2 });
  });

  it('refuses a second selector call', () => {
    const count = createCallCounter(vi.fn(), vi.fn());
    count('selector');
    expect(() => count('selector')).toThrow(/second selector call/);
  });

  it('does not count a call whose charge failed, and charges again', () => {
    const charge = vi
      .fn()
      .mockImplementationOnce(() => {
        throw quotaError;
      })
      .mockImplementation(() => {});
    const publish = vi.fn();
    const count = createCallCounter(charge, publish);
    expect(() => count('selector')).toThrow(quotaError);
    expect(publish).not.toHaveBeenCalled();
    count('selector');
    expect(charge).toHaveBeenCalledTimes(2);
  });
});
