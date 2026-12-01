// The one direct request after the fault-injection proxy is removed: it counts
// as evidence only when the gateway answered it and reported model calls.
import { describe, expect, it, vi } from 'vitest';
import {
  DIRECT_QUESTION,
  directRouteRequest,
} from '../../../tests/ask/release-direct.ts';
import { MODEL_CALLS_HEADER } from '../../../services/ask/server.ts';

const HOST = '192.0.2.55:8091';
const ORIGIN = 'http://127.0.0.1:8080';
const reply = (status: number, calls?: string) => ({
  status,
  headers:
    calls === undefined ? {} : { [MODEL_CALLS_HEADER.toLowerCase()]: calls },
  text: '{}',
});

describe('directRouteRequest', () => {
  it('asks one question of the site origin and reports the model calls', async () => {
    const send = vi.fn(async () => reply(200, '2'));
    const result = await directRouteRequest({
      httpUrl: ORIGIN,
      host: HOST,
      send,
    });
    expect(result).toEqual({ host: HOST, modelCalls: 2 });
    expect(send).toHaveBeenCalledTimes(1);
    const [call] = send.mock.calls[0] as unknown as [
      { transport: URL; body: string; method: string },
    ];
    expect(call.transport.origin).toBe(ORIGIN);
    expect(call.method).toBe('POST');
    expect(JSON.parse(call.body).question).toBe(DIRECT_QUESTION);
  });

  it('reports no model call when the header is missing or unreadable', async () => {
    for (const calls of [undefined, 'x']) {
      const result = await directRouteRequest({
        httpUrl: ORIGIN,
        host: HOST,
        send: async () => reply(200, calls),
      });
      expect(result).toEqual({ host: HOST, modelCalls: null });
    }
  });

  it('is no evidence when the gateway did not answer 200', async () => {
    const result = await directRouteRequest({
      httpUrl: ORIGIN,
      host: HOST,
      send: async () => reply(503, '1'),
    });
    expect(result).toBeNull();
  });

  it('is no evidence without a host to compare against', async () => {
    const send = vi.fn(async () => reply(200, '1'));
    expect(
      await directRouteRequest({ httpUrl: ORIGIN, host: null, send }),
    ).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('lets a failed request throw so the release records why', async () => {
    await expect(
      directRouteRequest({
        httpUrl: ORIGIN,
        host: HOST,
        send: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      }),
    ).rejects.toThrow(/ECONNREFUSED/);
  });
});
