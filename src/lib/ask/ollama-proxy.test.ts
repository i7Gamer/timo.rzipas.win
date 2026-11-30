import { createServer, request, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  startCuttableProxy,
  type CuttableProxy,
} from '../../../tests/ask/ollama-proxy.ts';

const LOOPBACK = '127.0.0.1';
const REPLY = 'fake ollama';
/** Long enough for a loopback reply, short enough to keep the suite fast. */
const HANG_MS = 300;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function fakeOllama(): Promise<{ port: number; server: Server }> {
  const server = createServer((req, res) => {
    if (req.url === '/stream') {
      res.write('start');
      return; // never ends: an in-flight response
    }
    res.end(REPLY);
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { port: (server.address() as AddressInfo).port, server };
}

async function proxyTo(port: number): Promise<CuttableProxy> {
  const proxy = await startCuttableProxy({
    listenHost: LOOPBACK,
    listenPort: 0,
    target: { host: LOOPBACK, port },
  });
  closers.push(() => proxy.close());
  return proxy;
}

/** One request on a fresh connection; resolves the body or the failure. */
function get(port: number, path = '/', timeoutMs = HANG_MS) {
  return new Promise<{ body?: string; error?: string }>((resolve) => {
    const req = request(
      { host: LOOPBACK, port, path, agent: false, timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ body }));
        res.on('aborted', () => resolve({ error: 'aborted' }));
        res.on('error', (error) => resolve({ error: error.message }));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ error: 'timeout' });
    });
    req.on('error', (error) => resolve({ error: error.message }));
    req.end();
  });
}

describe('cuttable proxy', () => {
  it('forwards requests while open', async () => {
    const { port } = await fakeOllama();
    const proxy = await proxyTo(port);
    expect(proxy.isCut).toBe(false);
    expect(await get(proxy.port)).toEqual({ body: REPLY });
  });

  it('holds new connections without answering while cut, then serves again once restored', async () => {
    const { port } = await fakeOllama();
    const proxy = await proxyTo(port);
    proxy.cut();
    expect(proxy.isCut).toBe(true);
    expect(await get(proxy.port)).toEqual({ error: 'timeout' });
    proxy.restore();
    expect(proxy.isCut).toBe(false);
    expect(await get(proxy.port)).toEqual({ body: REPLY });
  });

  it('drops a response that is in flight when cut', async () => {
    const { port } = await fakeOllama();
    const proxy = await proxyTo(port);
    const inFlight = get(proxy.port, '/stream', 5_000);
    await new Promise((resolve) => setTimeout(resolve, HANG_MS));
    proxy.cut();
    expect((await inFlight).error).toBeDefined();
  });

  it('resets connections that were held during the outage on restore', async () => {
    const { port } = await fakeOllama();
    const proxy = await proxyTo(port);
    proxy.cut();
    const held = get(proxy.port, '/', 5_000);
    await new Promise((resolve) => setTimeout(resolve, HANG_MS));
    proxy.restore();
    expect((await held).error).toBeDefined();
  });

  it('is idempotent for cut and restore', async () => {
    const { port } = await fakeOllama();
    const proxy = await proxyTo(port);
    proxy.restore();
    proxy.cut();
    proxy.cut();
    expect(proxy.isCut).toBe(true);
    proxy.restore();
    proxy.restore();
    expect(await get(proxy.port)).toEqual({ body: REPLY });
  });

  it('closes the client connection when the target is unreachable', async () => {
    const unused = await new Promise<number>((resolve) => {
      const probe = createNetServer().listen(0, LOOPBACK, () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    const proxy = await proxyTo(unused);
    expect((await get(proxy.port)).error).toBeDefined();
    // The proxy survives a failed upstream connection.
    expect((await get(proxy.port)).error).toBeDefined();
  });

  it('frees its port on close, also while cut, and close is repeatable', async () => {
    const { port } = await fakeOllama();
    const proxy = await startCuttableProxy({
      listenHost: LOOPBACK,
      listenPort: 0,
      target: { host: LOOPBACK, port },
    });
    proxy.cut();
    const held = get(proxy.port, '/', 5_000);
    await new Promise((resolve) => setTimeout(resolve, HANG_MS));
    await proxy.close();
    expect((await held).error).toBeDefined();
    expect((await get(proxy.port)).error).toBeDefined();
    await proxy.close();
  });

  it('fails to start when the port is taken', async () => {
    const { port } = await fakeOllama();
    await expect(
      startCuttableProxy({
        listenHost: LOOPBACK,
        listenPort: port,
        target: { host: LOOPBACK, port },
      }),
    ).rejects.toThrow(/EADDRINUSE/);
  });
});
