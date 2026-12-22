// The gateway's health response tells an operator which build is running.
// It carries no secret, URL or host.
import { afterEach, describe, expect, it } from 'vitest';
import {
  gitShaFromEnv,
  healthBody,
  HEALTH_PATH,
  UNKNOWN_SHA,
} from '../../../services/ask/health.ts';
import { send, startGateway, stopGateways } from './gateway-client';
import { corpusVersion } from './version.ts';

const SHA = 'a'.repeat(40);
const HTTP_OK = 200;
const HTTP_NOT_ALLOWED = 405;
const HEALTH_KEYS = ['corpusVersion', 'gitSha', 'model', 'modelRuntime'];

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
    const identity = {
      gitSha: SHA,
      modelRuntime: 'llama-server',
      model: 'gemma4-e4b@sha256-x',
    };
    const body = healthBody(identity);
    expect(Object.keys(body).sort()).toEqual(HEALTH_KEYS);
    expect(body).toEqual({ ...identity, corpusVersion });
  });
});

describe('GET /api/ask/health on the gateway', () => {
  afterEach(stopGateways);

  it('names the model and carries no secrets or hosts', async () => {
    const port = await startGateway({
      model: { runtime: 'ollama', name: 'qwen3:1.7b' },
    });
    const { status, headers, body } = await send(port, {
      method: 'GET',
      path: HEALTH_PATH,
    });
    expect(status).toBe(HTTP_OK);
    expect(headers['cache-control']).toBe('no-store');
    expect(Object.keys(body as object).sort()).toEqual(HEALTH_KEYS);
    expect(body).toMatchObject({
      corpusVersion,
      model: 'qwen3:1.7b',
      modelRuntime: 'ollama',
    });
    expect(JSON.stringify(body)).not.toMatch(/https?:|key|token/i);
  });

  it('allows GET and HEAD only', async () => {
    const port = await startGateway();
    const { status } = await send(port, { path: HEALTH_PATH });
    expect(status).toBe(HTTP_NOT_ALLOWED);
  });
});
