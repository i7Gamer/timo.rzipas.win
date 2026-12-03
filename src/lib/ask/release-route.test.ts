// The release-owned forwarding route: one forwarder for both phases, cut and
// restored by the recovery phase over IPC, plus the reset confirmation and the
// docker seam.
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  answerRouteRequest,
  confirmReset,
  dockerCommand,
  FORWARDED_URL_FLAG,
  ipcRouteControl,
  isRouteAck,
  isRouteRequest,
  releaseRoutePlan,
  routePhaseArgs,
  DIRECT_GATEWAY_FLAG,
  DIRECT_HTTP_FLAG,
  DIRECT_ORIGIN_FLAG,
  ROUTE_CONTROL_FLAG,
  startReleaseRoute,
  stripRouteFlags,
  type RouteChannel,
  type RouteRequest,
} from '../../../tests/ask/release-route.ts';

const PROXY_PLAN = {
  kind: 'proxy' as const,
  listenHost: '0.0.0.0',
  listenPort: 11500,
  target: { host: '192.0.2.10', port: 8080 },
  gatewayUrl: 'http://192.0.2.20:11500',
};
const ACK_TIMEOUT_MS = 50;

const fakeProxy = () => ({
  port: 11500,
  isCut: false,
  cut: vi.fn(),
  restore: vi.fn(),
  close: vi.fn(async () => undefined),
});

describe('stripRouteFlags', () => {
  it('removes the route flags with their values only', () => {
    expect(
      stripRouteFlags([
        '--http',
        'http://127.0.0.1:8080',
        '--recovery-proxy',
        'http://192.0.2.20:11500',
        '--recovery-proxy-bind',
        '0.0.0.0',
        '--candidate-sha',
        'abc',
      ]),
    ).toEqual(['--http', 'http://127.0.0.1:8080', '--candidate-sha', 'abc']);
  });

  it('keeps the direct-stack flags away from the phases', () => {
    expect(
      stripRouteFlags([
        '--candidate-sha',
        'abc',
        DIRECT_HTTP_FLAG,
        'http://127.0.0.1:8081',
        DIRECT_GATEWAY_FLAG,
        'http://127.0.0.1:8081',
        DIRECT_ORIGIN_FLAG,
        'https://site.example',
      ]),
    ).toEqual(['--candidate-sha', 'abc']);
  });

  it('leaves a command line without route flags alone', () => {
    expect(stripRouteFlags(['--http', 'x'])).toEqual(['--http', 'x']);
  });
});

describe('routePhaseArgs', () => {
  it('gives the gate only the forwarded model URL', () => {
    expect(routePhaseArgs(PROXY_PLAN, 'gate')).toEqual([
      FORWARDED_URL_FLAG,
      PROXY_PLAN.gatewayUrl,
    ]);
  });

  it('gives the recovery the URL and IPC control, never a proxy of its own', () => {
    const args = routePhaseArgs(PROXY_PLAN, 'recovery');
    expect(args).toEqual([
      FORWARDED_URL_FLAG,
      PROXY_PLAN.gatewayUrl,
      ROUTE_CONTROL_FLAG,
      'ipc',
    ]);
    expect(args).not.toContain('--recovery-proxy');
  });

  it('gives a compose-pause plan IPC control only in the recovery, no URL', () => {
    expect(routePhaseArgs({ kind: 'compose-pause' }, 'gate')).toEqual([]);
    expect(routePhaseArgs({ kind: 'compose-pause' }, 'recovery')).toEqual([
      ROUTE_CONTROL_FLAG,
      'ipc',
    ]);
  });
});

describe('route messages', () => {
  it.each([
    [{ type: 'route', op: 'cut', id: 1 }, true],
    [{ type: 'route', op: 'restore', id: 2 }, true],
    [{ type: 'route', op: 'drop', id: 1 }, false],
    [{ type: 'route', op: 'cut', id: 1.5 }, false],
    [{ type: 'other', op: 'cut', id: 1 }, false],
    [null, false],
    ['cut', false],
  ])('recognises the request %j: %s', (message, expected) => {
    expect(isRouteRequest(message)).toBe(expected);
  });

  it.each([
    [{ type: 'route-ack', id: 1, ok: true }, true],
    [{ type: 'route-ack', id: 1, ok: 'yes' }, false],
    [{ type: 'route-ack', id: 1.5, ok: true }, false],
    [{ type: 'route', id: 1, ok: true }, false],
    [[], false],
  ])('recognises the ack %j: %s', (message, expected) => {
    expect(isRouteAck(message)).toBe(expected);
  });

  it('applies a cut and a restore to the proxy and acknowledges', () => {
    const proxy = fakeProxy();
    expect(
      answerRouteRequest(proxy, { type: 'route', op: 'cut', id: 3 }),
    ).toEqual({ type: 'route-ack', id: 3, ok: true });
    expect(
      answerRouteRequest(proxy, { type: 'route', op: 'restore', id: 4 }),
    ).toEqual({ type: 'route-ack', id: 4, ok: true });
    expect(proxy.cut).toHaveBeenCalledOnce();
    expect(proxy.restore).toHaveBeenCalledOnce();
  });

  it('reports a failing proxy as a failed ack, not a throw', () => {
    const proxy = fakeProxy();
    proxy.cut.mockImplementation(() => {
      throw new Error('socket gone');
    });
    expect(
      answerRouteRequest(proxy, { type: 'route', op: 'cut', id: 5 }),
    ).toEqual({ type: 'route-ack', id: 5, ok: false, error: 'socket gone' });
    proxy.restore.mockImplementation(() => {
      throw 'plain';
    });
    expect(
      answerRouteRequest(proxy, { type: 'route', op: 'restore', id: 6 }),
    ).toMatchObject({ ok: false, error: 'plain' });
  });
});

describe('ipcRouteControl', () => {
  /** A channel whose parent side answers through `reply`. */
  const channel = (
    reply: (request: RouteRequest, emit: (message: unknown) => void) => void,
    sendError?: Error,
  ) => {
    const emitter = new EventEmitter();
    const sent: RouteRequest[] = [];
    const impl: RouteChannel = {
      send: (message, callback) => {
        sent.push(message);
        if (sendError) callback?.(sendError);
        else
          queueMicrotask(() =>
            reply(message, (m) => emitter.emit('message', m)),
          );
      },
      on: (event, listener) => emitter.on(event, listener),
      off: (event, listener) => emitter.off(event, listener),
    };
    return { impl, sent, emitter };
  };

  it('sends a request and resolves on its ack', async () => {
    const { impl, sent, emitter } = channel((request, emit) => {
      emit({ type: 'route-ack', id: request.id + 100, ok: true }); // other id
      emit({ type: 'unrelated' });
      emit({ type: 'route-ack', id: request.id, ok: true });
    });
    const control = ipcRouteControl(impl, ACK_TIMEOUT_MS);
    await control.cut();
    await control.restore();
    expect(sent.map(({ op }) => op)).toEqual(['cut', 'restore']);
    expect(sent.map(({ id }) => id)).toEqual([1, 2]);
    expect(emitter.listenerCount('message')).toBe(0);
  });

  it('rejects with the parent’s error', async () => {
    const { impl } = channel((request, emit) =>
      emit({ type: 'route-ack', id: request.id, ok: false, error: 'busy' }),
    );
    await expect(ipcRouteControl(impl, ACK_TIMEOUT_MS).cut()).rejects.toThrow(
      'busy',
    );
  });

  it('rejects a failed ack that names no error', async () => {
    const { impl } = channel((request, emit) =>
      emit({ type: 'route-ack', id: request.id, ok: false }),
    );
    await expect(
      ipcRouteControl(impl, ACK_TIMEOUT_MS).restore(),
    ).rejects.toThrow('route restore failed');
  });

  it('rejects when no ack arrives and stops listening', async () => {
    const { impl, emitter } = channel(() => undefined);
    await expect(ipcRouteControl(impl, ACK_TIMEOUT_MS).cut()).rejects.toThrow(
      'route cut was not acknowledged',
    );
    expect(emitter.listenerCount('message')).toBe(0);
  });

  it('rejects when the channel cannot send', async () => {
    const { impl } = channel(() => undefined, new Error('channel closed'));
    await expect(ipcRouteControl(impl, ACK_TIMEOUT_MS).cut()).rejects.toThrow(
      'channel closed',
    );
  });

  it('rejects when send throws', async () => {
    const { impl } = channel(() => undefined);
    impl.send = () => {
      throw new Error('no ipc');
    };
    await expect(ipcRouteControl(impl, ACK_TIMEOUT_MS).cut()).rejects.toThrow(
      'no ipc',
    );
    impl.send = () => {
      throw 'plain';
    };
    await expect(ipcRouteControl(impl, ACK_TIMEOUT_MS).cut()).rejects.toThrow(
      'plain',
    );
  });
});

describe('startReleaseRoute', () => {
  it('starts nothing for a compose-pause plan without a ledger', async () => {
    const start = vi.fn();
    expect(await startReleaseRoute({ kind: 'compose-pause' }, start)).toBe(
      undefined,
    );
    expect(start).not.toHaveBeenCalled();
  });

  describe('a compose-pause plan with the release ledger', () => {
    const ledger = () => ({
      begin: vi.fn(),
      pause: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
      restore: vi.fn(),
    });
    const open = async (l = ledger()) => ({
      l,
      route: (await startReleaseRoute({ kind: 'compose-pause' }, vi.fn(), l))!,
    });

    it('starts no forwarder; a cut pauses and a restore resumes the model server', async () => {
      const start = vi.fn();
      const l = ledger();
      const route = (await startReleaseRoute(
        { kind: 'compose-pause' },
        start,
        l,
      ))!;
      expect(start).not.toHaveBeenCalled();
      expect(await route.answer({ type: 'route', op: 'cut', id: 1 })).toEqual({
        type: 'route-ack',
        id: 1,
        ok: true,
      });
      expect(
        await route.answer({ type: 'route', op: 'restore', id: 2 }),
      ).toMatchObject({ id: 2, ok: true });
      expect(l.pause).toHaveBeenCalledWith('ollama');
      expect(l.resume).toHaveBeenCalledWith('ollama');
      await route.close();
    });

    it('answers a refused pause as a failed ack, never a throw', async () => {
      const { l, route } = await open();
      l.pause.mockRejectedValue(new Error('ollama was already paused'));
      expect(await route.answer({ type: 'route', op: 'cut', id: 3 })).toEqual({
        type: 'route-ack',
        id: 3,
        ok: false,
        error: 'ollama was already paused',
      });
      l.resume.mockRejectedValue('plain');
      expect(
        await route.answer({ type: 'route', op: 'restore', id: 4 }),
      ).toMatchObject({ ok: false, error: 'plain' });
    });
  });

  it('starts one forwarder, answers on it and closes it', async () => {
    const proxy = fakeProxy();
    const start = vi.fn(async () => proxy);
    const route = await startReleaseRoute(PROXY_PLAN, start);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith(PROXY_PLAN);
    expect((await route!.answer({ type: 'route', op: 'cut', id: 1 })).ok).toBe(
      true,
    );
    expect(proxy.cut).toHaveBeenCalledOnce();
    await route!.close();
    expect(proxy.close).toHaveBeenCalledOnce();
  });
});

describe('confirmReset', () => {
  it('confirms a changed start time', () => {
    expect(
      confirmReset('2026-12-01T10:00:00Z', '2026-12-01T10:05:00Z'),
    ).toEqual({ ok: true, reason: null });
  });

  it('refuses an unchanged start time', () => {
    expect(confirmReset('t', 't')).toMatchObject({
      ok: false,
      reason: 'the gateway was not restarted',
    });
  });

  it.each([
    [null, 't'],
    ['t', null],
    ['', 't'],
  ])('refuses a missing reading (%j, %j)', (before, after) => {
    expect(confirmReset(before, after)).toMatchObject({
      ok: false,
      reason: 'the gateway start time could not be read',
    });
  });
});

describe('dockerCommand', () => {
  it('runs the docker executable by default', () => {
    expect(dockerCommand({})).toEqual({ file: 'docker', prefix: [] });
  });

  it('runs a script under node when one is given', () => {
    expect(
      dockerCommand({ ASK_EVAL_DOCKER_SCRIPT: 'fake-docker.mjs' }),
    ).toEqual({ file: process.execPath, prefix: ['fake-docker.mjs'] });
  });
});

describe('releaseRoutePlan', () => {
  const DIGEST = 'c'.repeat(64);
  const OLLAMA_ENV = { ASK_MODEL_RUNTIME: 'ollama' };
  const llamaEnv = {
    ASK_MODEL_RUNTIME: 'llama-server',
    ASK_LLAMA_URL: 'http://192.0.2.55:8080',
    ASK_LLAMA_API_KEY_FILE: '/run/secrets/llama-key',
    ASK_LLAMA_MODEL_ALIAS: `qwen3-1.7b@sha256-${DIGEST}`,
  };
  const PROXY_FLAGS = ['--recovery-proxy', 'http://192.0.2.20:11500'];

  it('plans a proxy for llama-server, whose host has no container', () => {
    expect(releaseRoutePlan(PROXY_FLAGS, llamaEnv)).toMatchObject({
      kind: 'proxy',
      gatewayUrl: 'http://192.0.2.20:11500',
      target: { host: '192.0.2.55', port: 8080 },
    });
  });

  it('honours the proxy bind address', () => {
    expect(
      releaseRoutePlan(
        [...PROXY_FLAGS, '--recovery-proxy-bind', '192.0.2.20'],
        llamaEnv,
      ),
    ).toMatchObject({ listenHost: '192.0.2.20' });
  });

  it('refuses llama-server without a proxy before anything starts', () => {
    expect(() => releaseRoutePlan([], llamaEnv)).toThrow(/ASK_LLAMA_URL/);
  });

  it('pauses a local Ollama through Compose', () => {
    expect(releaseRoutePlan([], OLLAMA_ENV)).toEqual({
      kind: 'compose-pause',
    });
  });

  it('refuses a proxy for a local Ollama', () => {
    expect(() => releaseRoutePlan(PROXY_FLAGS, OLLAMA_ENV)).toThrow(
      /remote Ollama/,
    );
  });
});
