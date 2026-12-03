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
const HEALTH_KEYS = ['corpusVersion', 'gitSha', 'modelAlias', 'modelRuntime'];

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
  it('has exactly the four public fields', () => {
    const body = healthBody({
      gitSha: SHA,
      modelRuntime: 'llama-server',
      modelAlias: 'gemma4-e4b@sha256-x',
    });
    expect(Object.keys(body).sort()).toEqual(HEALTH_KEYS);
    expect(body).toEqual({
      gitSha: SHA,
      corpusVersion,
      modelRuntime: 'llama-server',
      modelAlias: 'gemma4-e4b@sha256-x',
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
    expect(JSON.stringify(body)).not.toMatch(/https?:|key|token|:\d{2,5}/i);
  });

  it('refuses a POST', async () => {
    const response = await fetch((await base()) + HEALTH_PATH, {
      method: 'POST',
    });
    expect(response.status).toBe(HTTP_NOT_ALLOWED);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
  });
});
