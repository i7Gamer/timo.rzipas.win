// The gateway's health response tells an operator which build is running.
// It carries no secret, URL or host.
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  gitShaFromEnv,
  healthBody,
  HEALTH_PATH,
  UNKNOWN_SHA,
} from '../../../services/ask/health.ts';
import { createGateway } from '../../../services/ask/server.ts';
import { corpusVersion } from './version.ts';

const SHA = 'a'.repeat(40);
const HTTP_OK = 200;
const HTTP_NOT_ALLOWED = 405;
const HEALTH_KEYS = [
  'corpusVersion',
  'gitSha',
  'modelAlias',
  'modelRuntime',
  'profile',
  'ranker',
  'rankerAddress',
  'selectorTimeoutMs',
];
const RELEASE_MS = 6000;
const EXPERIMENT_MS = 8000;
const SERVICE = 'http://ask-ranker:4515';
const LOOPBACK_RANKER = 'http://127.0.0.1:4515';
const CUSTOM_LOOPBACK = 'http://127.0.0.1:4535';

describe('gitShaFromEnv', () => {
  it('reads the build SHA from ASK_GIT_SHA', () => {
    expect(gitShaFromEnv({ ASK_GIT_SHA: SHA })).toBe(SHA);
  });
  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['not hexadecimal', 'main; rm -rf'],
    ['too short', 'abc'],
    ['too long', 'a'.repeat(65)],
  ])('is unknown when %s', (_name, value) => {
    expect(gitShaFromEnv({ ASK_GIT_SHA: value })).toBe(UNKNOWN_SHA);
  });
});

describe('healthBody', () => {
  it('has exactly the public fields', () => {
    const body = healthBody({
      gitSha: SHA,
      modelRuntime: 'llama-server',
      modelAlias: 'gemma4-e4b@sha256-x',
      selectorTimeoutMs: RELEASE_MS,
      profile: 'container',
      ranker: 'service',
      rankerAddress: SERVICE,
    });
    expect(Object.keys(body).sort()).toEqual(HEALTH_KEYS);
    expect(body).toEqual({
      gitSha: SHA,
      corpusVersion,
      modelRuntime: 'llama-server',
      modelAlias: 'gemma4-e4b@sha256-x',
      selectorTimeoutMs: RELEASE_MS,
      profile: 'container',
      ranker: 'service',
      rankerAddress: SERVICE,
    });
  });
});

describe('GET /api/ask/health on the gateway', () => {
  let gateway: Server | undefined;
  afterEach(async () => {
    await new Promise((resolve) =>
      gateway ? gateway.close(resolve) : resolve(0),
    );
    gateway = undefined;
  });
  const base = async () => {
    gateway = createGateway({ local: false });
    await new Promise<void>((resolve) =>
      gateway!.listen(0, '127.0.0.1', resolve),
    );
    const address = gateway.address();
    return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  };

  it('answers with the health body and no secrets or hosts', async () => {
    const response = await fetch((await base()) + HEALTH_PATH);
    expect(response.status).toBe(HTTP_OK);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(HEALTH_KEYS);
    expect(body.corpusVersion).toBe(corpusVersion);
    expect(JSON.stringify(body)).not.toMatch(/https?:|key|token|\w:\d{2,5}/i);
  });

  it('reports the effective deadline, the profile and the ranker state', async () => {
    const body = (await (
      await fetch((await base()) + HEALTH_PATH)
    ).json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      selectorTimeoutMs: RELEASE_MS,
      profile: 'native',
      ranker: 'none',
      rankerAddress: 'none',
    });
  });

  it.each([
    [
      'a configured 8,000 ms',
      { selectorTimeout: EXPERIMENT_MS },
      { selectorTimeoutMs: EXPERIMENT_MS },
    ],
    [
      'a service ranker',
      {
        rank: async () => [],
        rankerInfo: { kind: 'service' as const, address: SERVICE },
        profile: 'container' as const,
      },
      { ranker: 'service', rankerAddress: SERVICE, profile: 'container' },
    ],
    [
      'a service ranker on a native gateway',
      {
        rank: async () => [],
        rankerInfo: { kind: 'service' as const, address: SERVICE },
      },
      { ranker: 'service', rankerAddress: SERVICE, profile: 'native' },
    ],
    [
      'a loopback ranker on the default port',
      { rank: async () => [] },
      { ranker: 'loopback', rankerAddress: LOOPBACK_RANKER },
    ],
    [
      'a loopback ranker on another port',
      {
        rank: async () => [],
        rankerInfo: { kind: 'loopback' as const, address: CUSTOM_LOOPBACK },
      },
      { ranker: 'loopback', rankerAddress: CUSTOM_LOOPBACK },
    ],
  ])('reports %s', async (_name, options, expected) => {
    gateway = createGateway({ local: false, ...options });
    await new Promise<void>((resolve) =>
      gateway!.listen(0, '127.0.0.1', resolve),
    );
    const address = gateway.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const body = await (
      await fetch('http://127.0.0.1:' + port + HEALTH_PATH)
    ).json();
    expect(body).toMatchObject(expected);
  });

  it('reports the ranker the gateway uses now, not the one it started with', async () => {
    let active = true;
    gateway = createGateway({
      local: false,
      rank: async () => [],
      rankerInfo: {
        kind: 'service',
        address: SERVICE,
        active: () => active,
      },
    });
    await new Promise<void>((resolve) =>
      gateway!.listen(0, '127.0.0.1', resolve),
    );
    const address = gateway.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}${HEALTH_PATH}`;
    const read = async () => (await fetch(url)).json();
    expect(await read()).toMatchObject({
      ranker: 'service',
      rankerAddress: SERVICE,
    });
    active = false;
    expect(await read()).toMatchObject({
      ranker: 'none',
      rankerAddress: 'none',
    });
  });

  it('refuses a POST', async () => {
    const response = await fetch((await base()) + HEALTH_PATH, {
      method: 'POST',
    });
    expect(response.status).toBe(HTTP_NOT_ALLOWED);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
  });
});
