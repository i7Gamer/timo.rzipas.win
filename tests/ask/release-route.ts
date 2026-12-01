// The release owns one isolated forwarding route around both phases. It is
// set up once, uncut, before the gate; the recovery phase asks the release (over
// an IPC channel) to cut and restore it, so no second forwarder is ever created
// and the gateway talks to the same address in both phases.
import type { CuttableProxy } from './ollama-proxy.ts';
import type { PhaseName } from './receipt.ts';
import { modelSettings, modelSettingsEnv } from './llama-server.ts';
import { flagValue, recoveryPlan, type RecoveryPlan } from './remote-ollama.ts';

export const FORWARDED_URL_FLAG = '--forwarded-model-url';
export const ROUTE_CONTROL_FLAG = '--route-control';
export const ROUTE_CONTROL_IPC = 'ipc';
export const RECOVERY_PROXY_FLAG = '--recovery-proxy';
export const RECOVERY_PROXY_BIND_FLAG = '--recovery-proxy-bind';
/** Flags that carry a value and belong to the route, not to a phase. */
const ROUTE_VALUE_FLAGS = [RECOVERY_PROXY_FLAG, RECOVERY_PROXY_BIND_FLAG];
/** Flags only the release chooses, per phase. */
export const RESERVED_ROUTE_FLAGS = [FORWARDED_URL_FLAG, ROUTE_CONTROL_FLAG];

export type RouteOp = 'cut' | 'restore';
export interface RouteRequest {
  type: 'route';
  op: RouteOp;
  id: number;
}
export interface RouteAck {
  type: 'route-ack';
  id: number;
  ok: boolean;
  error?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The command line without the flags that configure the route. */
export function stripRouteFlags(argv: readonly string[]) {
  return argv.filter(
    (arg, index) =>
      !ROUTE_VALUE_FLAGS.includes(arg) &&
      !ROUTE_VALUE_FLAGS.includes(argv[index - 1] ?? ''),
  );
}

/** The route-only arguments of one phase: none without a proxy plan. */
export function routePhaseArgs(plan: RecoveryPlan, phase: PhaseName) {
  if (plan.kind !== 'proxy') return [];
  return [
    FORWARDED_URL_FLAG,
    plan.gatewayUrl,
    ...(phase === 'recovery' ? [ROUTE_CONTROL_FLAG, ROUTE_CONTROL_IPC] : []),
  ];
}

export function isRouteRequest(message: unknown): message is RouteRequest {
  return (
    isRecord(message) &&
    message.type === 'route' &&
    (message.op === 'cut' || message.op === 'restore') &&
    Number.isInteger(message.id)
  );
}

export function isRouteAck(message: unknown): message is RouteAck {
  return (
    isRecord(message) &&
    message.type === 'route-ack' &&
    Number.isInteger(message.id) &&
    typeof message.ok === 'boolean'
  );
}

/** Applies one request to the owned proxy and answers it; never throws. */
export function answerRouteRequest(
  proxy: Pick<CuttableProxy, 'cut' | 'restore'>,
  request: RouteRequest,
): RouteAck {
  try {
    proxy[request.op]();
    return { type: 'route-ack', id: request.id, ok: true };
  } catch (error) {
    return {
      type: 'route-ack',
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The side of an IPC channel the evaluator child has. */
export interface RouteChannel {
  send(
    message: RouteRequest,
    callback?: (error: Error | null) => void,
  ): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  off(event: 'message', listener: (message: unknown) => void): unknown;
}

/** Cut and restore requests over the channel; each waits for its ack. */
export function ipcRouteControl(channel: RouteChannel, timeoutMs: number) {
  let nextId = 0;
  const request = (op: RouteOp) =>
    new Promise<void>((resolve, reject) => {
      const id = (nextId += 1);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        channel.off('message', onMessage);
        if (error) reject(error);
        else resolve();
      };
      const onMessage = (message: unknown) => {
        if (!isRouteAck(message) || message.id !== id) return;
        finish(
          message.ok
            ? undefined
            : new Error(message.error ?? `route ${op} failed`),
        );
      };
      const timer = setTimeout(
        () => finish(new Error(`route ${op} was not acknowledged`)),
        timeoutMs,
      );
      channel.on('message', onMessage);
      try {
        channel.send({ type: 'route', op, id }, (error) => {
          if (error) finish(error);
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  return {
    cut: () => request('cut'),
    restore: () => request('restore'),
  };
}

/** Starts the one forwarder for a proxy plan; no proxy plan, no route. */
export async function startReleaseRoute(
  plan: RecoveryPlan,
  start: (
    plan: Extract<RecoveryPlan, { kind: 'proxy' }>,
  ) => Promise<CuttableProxy>,
) {
  if (plan.kind !== 'proxy') return undefined;
  const proxy = await start(plan);
  return {
    proxy,
    /** Answers the recovery phase's requests on the one forwarder. */
    answer: (request: RouteRequest) => answerRouteRequest(proxy, request),
    close: () => proxy.close(),
  };
}

/**
 * Whether the gateway restart really happened: its container's start time
 * must have changed. A missing reading either side is not a confirmed reset.
 */
export function confirmReset(before: string | null, after: string | null) {
  if (!before || !after)
    return { ok: false, reason: 'the gateway start time could not be read' };
  return before === after
    ? { ok: false, reason: 'the gateway was not restarted' }
    : { ok: true, reason: null };
}

/** The docker executable and its leading arguments; overridable for tests. */
export function dockerCommand(env: Record<string, string | undefined>) {
  const script = env.ASK_EVAL_DOCKER_SCRIPT;
  return script
    ? { file: process.execPath, prefix: [script] }
    : { file: 'docker', prefix: [] as string[] };
}

/** A faked Docker command is a test adapter, never the live collector. */
export const collectorFor = (env: Record<string, string | undefined>) =>
  env.ASK_EVAL_DOCKER_SCRIPT ? 'fixture' : 'live';

/**
 * How the release's outage is produced, from the model settings in the
 * environment and the route flags; refuses (before anything starts) a model
 * server that has neither a container to pause nor a proxy to cut.
 */
export function releaseRoutePlan(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): RecoveryPlan {
  const settings = modelSettings(modelSettingsEnv('http', env));
  const isLlama = settings.runtime === 'llama-server';
  return recoveryPlan({
    settings:
      settings.runtime === 'llama-server'
        ? { ...settings.llama, remote: true }
        : settings.ollama,
    proxyUrl: flagValue(argv, RECOVERY_PROXY_FLAG),
    bind: flagValue(argv, RECOVERY_PROXY_BIND_FLAG),
    urlSetting: isLlama ? 'ASK_LLAMA_URL' : 'ASK_OLLAMA_URL',
  });
}
