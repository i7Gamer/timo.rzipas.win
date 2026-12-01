// Lane 1 P2: the evaluator reaches a candidate over loopback (transport) but
// asks as the browser does (public Host and Origin from the candidate's own
// ASK_ORIGIN). Proven against a real gateway configured like the public example.
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../../../services/ask/server';
import {
  browserIdentity,
  browserRequest,
  identityFromEnvironment,
  publicOrigin,
} from '../../../tests/ask/transport.ts';

const PUBLIC_ORIGIN = 'https://ask.example.org';
const HTTP_FORBIDDEN = 403;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_ALLOWED = 405;
const REQUEST_TIMEOUT_MS = 5_000;

let gateway: Server | undefined;
afterEach(async () => {
  await new Promise((resolve) =>
    gateway ? gateway.close(resolve) : resolve(0),
  );
  gateway = undefined;
});

async function transportUrl() {
  gateway = createGateway({ local: false, origins: [PUBLIC_ORIGIN] });
  await new Promise<void>((resolve) =>
    gateway!.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return new URL(`http://127.0.0.1:${address.port}`);
}

const send = (
  transport: URL,
  identity: ReturnType<typeof browserIdentity>,
  method = 'POST',
) =>
  browserRequest({
    transport,
    identity,
    method,
    body: '{"not":"a question"}',
    timeoutMs: REQUEST_TIMEOUT_MS,
  });

describe('a disposable gateway configured like the public example', () => {
  it('refuses the loopback transport identity (the origin check stays strict)', async () => {
    const transport = await transportUrl();
    const response = await send(transport, browserIdentity(transport.origin));
    expect(response.status).toBe(HTTP_FORBIDDEN);
  });

  it('accepts the browser-facing identity over the same loopback transport', async () => {
    const transport = await transportUrl();
    const identity = identityFromEnvironment(
      transport.origin,
      `PATH=/usr/bin\nASK_ORIGIN=${PUBLIC_ORIGIN}\n`,
    );
    expect(identity).toEqual({
      host: 'ask.example.org',
      origin: PUBLIC_ORIGIN,
    });
    // Past the origin check the gateway rejects the malformed body instead.
    expect((await send(transport, identity)).status).toBe(HTTP_BAD_REQUEST);
  });

  it('still refuses a different public origin', async () => {
    const transport = await transportUrl();
    const response = await send(
      transport,
      browserIdentity('https://other.example.org'),
    );
    expect(response.status).toBe(HTTP_FORBIDDEN);
  });

  it('reads readiness over the transport without any origin', async () => {
    const transport = await transportUrl();
    const response = await send(
      transport,
      browserIdentity(transport.origin),
      'GET',
    );
    expect(response.status).toBe(HTTP_NOT_ALLOWED);
  });

  it('rejects a request that outlives its timeout', async () => {
    const transport = await transportUrl();
    await expect(
      browserRequest({
        transport,
        identity: browserIdentity(PUBLIC_ORIGIN),
        method: 'POST',
        body: '',
        timeoutMs: 0,
      }),
    ).rejects.toThrow();
  });
});

describe('publicOrigin', () => {
  it('reads the exact origin from the candidate environment', () => {
    expect(publicOrigin(`A=b\nASK_ORIGIN=${PUBLIC_ORIGIN}\r\nC=d`)).toBe(
      PUBLIC_ORIGIN,
    );
  });
  it.each([
    [''],
    ['A=b'],
    ['ASK_ORIGIN='],
    ['ASK_ORIGIN=https://ask.example.org/path'],
    ['ASK_ORIGIN=ftp://ask.example.org'],
    ['ASK_ORIGIN=not a url'],
    ['XASK_ORIGIN=https://ask.example.org'],
  ])('is null for %j', (env) => {
    expect(publicOrigin(env)).toBeNull();
  });
});

describe('identityFromEnvironment', () => {
  it('falls back to the transport origin without a configured origin', () => {
    expect(identityFromEnvironment('http://127.0.0.1:18093', 'A=b')).toEqual({
      host: '127.0.0.1:18093',
      origin: 'http://127.0.0.1:18093',
    });
  });
  it('falls back to the transport origin without an environment', () => {
    expect(identityFromEnvironment('http://127.0.0.1:18093', null)).toEqual({
      host: '127.0.0.1:18093',
      origin: 'http://127.0.0.1:18093',
    });
  });
});
