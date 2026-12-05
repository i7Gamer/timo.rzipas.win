import { readFileSync } from 'node:fs';
import { request, type Server } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGateway } from '../../../services/ask/server';

/**
 * Visitor identity behind the outer TLS proxy. nginx cannot run in this suite,
 * so realIp() models nginx's documented real_ip behaviour (ngx_http_realip_module
 * with real_ip_recursive on) from the directives in the shipped snippet, and
 * the gateway half runs for real.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const REAL_IP = read('deploy/ask-real-ip.example.conf');
const ASK_PROXY = read('deploy/ask-proxy.conf');

const OUTER_PROXY = '192.0.2.10';
const VISITOR_A = '203.0.113.1';
const VISITOR_B = '203.0.113.2';
const ATTACKER = '198.51.100.9';
const ORIGIN = 'http://127.0.0.1:4511';
const PER_CLIENT_PER_MINUTE = 4;
const OK = 200;
const TOO_MANY = 429;

function directive(name: string): string[] {
  return [...REAL_IP.matchAll(new RegExp(`^${name}\\s+([^;]+);`, 'gm'))].map(
    (match) => match[1].trim(),
  );
}

/** $remote_addr after real_ip, for a request from `peer` carrying `forwarded`. */
function realIp(peer: string, forwarded: string | undefined): string {
  const trusted = directive('set_real_ip_from');
  if (!trusted.includes(peer)) return peer;
  if (directive('real_ip_header')[0] !== 'X-Forwarded-For' || !forwarded)
    return peer;
  const chain = forwarded.split(',').map((hop) => hop.trim());
  const recursive = directive('real_ip_recursive')[0] === 'on';
  const hops = recursive ? [...chain].reverse() : [chain.at(-1)!];
  return hops.find((hop) => !trusted.includes(hop)) ?? chain[0];
}

describe('the shipped real_ip snippet', () => {
  it('trusts one documentation-range proxy and reads X-Forwarded-For recursively', () => {
    expect(directive('set_real_ip_from')).toEqual([OUTER_PROXY]);
    expect(directive('real_ip_header')).toEqual(['X-Forwarded-For']);
    expect(directive('real_ip_recursive')).toEqual(['on']);
  });

  it('still overwrites X-Forwarded-For for the gateway with the single real address', () => {
    expect(ASK_PROXY).toMatch(
      /^\s*proxy_set_header X-Forwarded-For \$remote_addr;/m,
    );
    expect(ASK_PROXY).not.toMatch(/proxy_add_x_forwarded_for/);
    expect(ASK_PROXY).not.toMatch(/\$http_x_forwarded_for/i);
  });
});

describe('realIp model', () => {
  it('uses the visitor the outer proxy reports', () => {
    expect(realIp(OUTER_PROXY, VISITOR_A)).toBe(VISITOR_A);
  });

  it('ignores a client-supplied prefix before the proxy-written address', () => {
    expect(realIp(OUTER_PROXY, `${ATTACKER}, ${VISITOR_A}`)).toBe(VISITOR_A);
  });

  it('ignores the header from an untrusted peer', () => {
    expect(realIp(ATTACKER, VISITOR_A)).toBe(ATTACKER);
  });

  it('falls back to the peer without a header', () => {
    expect(realIp(OUTER_PROXY, undefined)).toBe(OUTER_PROXY);
  });
});

let gateway: Server | undefined;
afterEach(async () => {
  if (gateway)
    await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  gateway = undefined;
});

async function openGateway() {
  const select = vi.fn(async () => ({
    status: 'answer' as const,
    slots: [1],
  }));
  gateway = createGateway({ select, trustProxy: true });
  await new Promise<void>((resolve) =>
    gateway!.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return address.port;
}

/** One question as nginx forwards it: X-Forwarded-For is the real_ip address. */
function ask(port: number, peer: string, forwarded: string | undefined) {
  return new Promise<number>((resolve, reject) => {
    request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/ask',
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4511',
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          'X-Forwarded-For': realIp(peer, forwarded),
        },
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    )
      .on('error', reject)
      .end(
        JSON.stringify({
          question: 'Where did Timo use Python and Flask?',
          locale: 'en',
        }),
      );
  });
}

describe('quota buckets behind the outer proxy', () => {
  it('gives two visitors separate buckets', async () => {
    const port = await openGateway();
    for (let sent = 0; sent < PER_CLIENT_PER_MINUTE; sent++)
      expect(await ask(port, OUTER_PROXY, VISITOR_A)).toBe(OK);
    expect(await ask(port, OUTER_PROXY, VISITOR_A)).toBe(TOO_MANY);
    expect(await ask(port, OUTER_PROXY, VISITOR_B)).toBe(OK);
  });

  it('lets a header from an untrusted source choose no bucket', async () => {
    const port = await openGateway();
    // The attacker reaches nginx directly and claims a fresh visitor each time.
    for (let sent = 0; sent < PER_CLIENT_PER_MINUTE; sent++)
      expect(await ask(port, ATTACKER, `203.0.113.${100 + sent}`)).toBe(OK);
    expect(await ask(port, ATTACKER, '203.0.113.200')).toBe(TOO_MANY);
    // Real visitors behind the proxy are unaffected.
    expect(await ask(port, OUTER_PROXY, VISITOR_A)).toBe(OK);
  });

  it('lets a forged prefix through the proxy choose no bucket', async () => {
    const port = await openGateway();
    for (let sent = 0; sent < PER_CLIENT_PER_MINUTE; sent++)
      expect(
        await ask(port, OUTER_PROXY, `203.0.113.${100 + sent}, ${VISITOR_A}`),
      ).toBe(OK);
    expect(await ask(port, OUTER_PROXY, `203.0.113.200, ${VISITOR_A}`)).toBe(
      TOO_MANY,
    );
  });
});
