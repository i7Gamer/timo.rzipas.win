// The one direct proof after the fault-injection proxy is removed: an
// explicitly configured direct stack answers the control question with the
// exact expected fact and source, and the built pages show the model mode.
import { describe, expect, it, vi } from 'vitest';
import {
  DIRECT_QUESTION,
  directRouteRequest,
} from '../../../tests/ask/release-direct.ts';
import {
  DIRECT_CONTROL,
  FRONTEND_MODEL_MODE,
} from '../../../tests/ask/receipt.ts';
import { MODEL_CALLS_HEADER } from '../../../services/ask/server.ts';
import {
  CLOSED_PROXY_URL,
  DIRECT_GATEWAY_URL,
  HOST,
  INSTANCE,
  PUBLIC_ORIGIN,
} from './release-evidence.ts';

const DIRECT_URL = 'http://127.0.0.1:8080';
const answer = (over: Record<string, unknown> = {}) => ({
  status: 'answer',
  mode: 'model',
  claims: [{ id: DIRECT_CONTROL.fact, sourceId: DIRECT_CONTROL.source }],
  sources: [{ id: DIRECT_CONTROL.source }],
  ...over,
});
const reply = (status: number, body: unknown, calls?: string) => ({
  status,
  headers:
    calls === undefined ? {} : { [MODEL_CALLS_HEADER.toLowerCase()]: calls },
  text: typeof body === 'string' ? body : JSON.stringify(body),
});
const page = (mode: string) => ({
  status: 200,
  headers: {},
  text: `<details data-ask-work data-mode="${mode}"></details>`,
});
const options = (over: Record<string, unknown> = {}) => ({
  directUrl: DIRECT_URL,
  directGatewayUrl: DIRECT_GATEWAY_URL,
  closedProxyUrl: CLOSED_PROXY_URL,
  directOrigin: PUBLIC_ORIGIN,
  publicOrigin: PUBLIC_ORIGIN as string | null,
  host: HOST as string | null,
  send: vi.fn(async () => reply(200, answer(), '2')),
  get: vi.fn(async () => page(FRONTEND_MODEL_MODE)),
  observeInstance: vi.fn(async () => ({ ...INSTANCE })),
  ...over,
});

describe('directRouteRequest', () => {
  it('asks the control question of the direct stack and records the proof', async () => {
    const config = options();
    const result = await directRouteRequest(config as never);
    expect(result).toEqual({
      host: HOST,
      modelCalls: 2,
      proof: {
        stack: {
          gatewayUrl: DIRECT_GATEWAY_URL,
          closedProxyUrl: CLOSED_PROXY_URL,
          origin: PUBLIC_ORIGIN,
          host: new URL(PUBLIC_ORIGIN).host,
          publicOrigin: PUBLIC_ORIGIN,
          publicHost: new URL(PUBLIC_ORIGIN).host,
        },
        control: {
          status: 'answer',
          fact: DIRECT_CONTROL.fact,
          source: DIRECT_CONTROL.source,
          modelCalls: 2,
        },
        frontend: { en: FRONTEND_MODEL_MODE, de: FRONTEND_MODEL_MODE },
        instance: INSTANCE,
        collector: 'live',
      },
    });
    expect(config.send).toHaveBeenCalledTimes(1);
    const [call] = config.send.mock.calls[0] as unknown as [
      { transport: URL; body: string; method: string; identity: object },
    ];
    expect(call.transport.origin).toBe(DIRECT_URL);
    expect(call.method).toBe('POST');
    expect(call.identity).toEqual({
      host: new URL(PUBLIC_ORIGIN).host,
      origin: PUBLIC_ORIGIN,
    });
    expect(JSON.parse(call.body).question).toBe(DIRECT_QUESTION);
    expect(DIRECT_QUESTION).toBe(DIRECT_CONTROL.question);
  });

  it('reads the frontend from the pages of the direct stack', async () => {
    const config = options({ get: vi.fn(async () => page('off')) });
    const result = await directRouteRequest(config as never);
    expect(result?.proof?.frontend).toEqual({ en: 'off', de: 'off' });
    const [first] = config.get.mock.calls[0] as unknown as [{ origin: string }];
    expect(first.origin).toBe(DIRECT_URL);
  });

  it.each([
    [
      'a fallback answer',
      answer({ status: 'unknown', claims: [] }),
      'unknown',
      null,
      null,
    ],
    [
      'a wrong answer',
      answer({ claims: [{ id: 'other', sourceId: 'x' }] }),
      'answer',
      'other',
      'x',
    ],
  ])('records %s as it is', async (_name, body, status, fact, source) => {
    const result = await directRouteRequest(
      options({ send: async () => reply(200, body, '1') }) as never,
    );
    expect(result?.proof?.control).toMatchObject({ status, fact, source });
  });

  it('records an unreadable body as no answer', async () => {
    const result = await directRouteRequest(
      options({ send: async () => reply(200, 'not json', '1') }) as never,
    );
    expect(result?.proof?.control).toEqual({
      status: null,
      fact: null,
      source: null,
      modelCalls: 1,
    });
  });

  it('reports no model call when the header is missing or unreadable', async () => {
    for (const calls of [undefined, 'x']) {
      const result = await directRouteRequest(
        options({ send: async () => reply(200, answer(), calls) }) as never,
      );
      expect(result?.modelCalls).toBeNull();
      expect(result?.proof?.control.modelCalls).toBeNull();
    }
  });

  it('is no evidence when the stack did not answer 200', async () => {
    const result = await directRouteRequest(
      options({ send: async () => reply(503, answer(), '1') }) as never,
    );
    expect(result).toBeNull();
  });

  it('is no evidence without a host or a configured direct stack', async () => {
    for (const over of [{ host: null }, { directUrl: null }]) {
      const config = options(over);
      expect(await directRouteRequest(config as never)).toBeNull();
      expect(config.send).not.toHaveBeenCalled();
    }
  });

  it('presents the configured origin, which a proof then compares', async () => {
    const result = await directRouteRequest(
      options({ directOrigin: 'https://evil.example' }) as never,
    );
    expect(result?.proof?.stack).toMatchObject({
      origin: 'https://evil.example',
      host: 'evil.example',
      publicOrigin: PUBLIC_ORIGIN,
    });
  });

  it('records the listener as not observed when the probe fails', async () => {
    const result = await directRouteRequest(
      options({ observeInstance: async () => null }) as never,
    );
    expect(result?.proof?.instance).toBeNull();
  });

  it('lets a failed request throw so the release records why', async () => {
    await expect(
      directRouteRequest(
        options({
          send: async () => {
            throw new Error('connect ECONNREFUSED');
          },
        }) as never,
      ),
    ).rejects.toThrow(/ECONNREFUSED/);
  });
});
