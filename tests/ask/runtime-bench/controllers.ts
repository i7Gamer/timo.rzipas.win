// Starts, unloads and stops the two runtimes, so only one model is ever
// resident and a cold start really is cold.
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { LOOPBACK } from '../../../services/ask/local-profile.ts';
import {
  GPU_LAYERS_ALL,
  type BenchSettings,
  type ModelSpec,
} from './config.ts';

export interface Controller {
  /** Makes this the only resident model of the runtime and loads it. */
  prepare(model: ModelSpec): Promise<void>;
  /**
   * Makes the next request cold. Returns the milliseconds spent loading
   * outside that request (llama-server loads at launch; Ollama on request).
   */
  coldStart(): Promise<number>;
  stop(): Promise<void>;
}

const API_TIMEOUT_MS = 10_000;
const UNLOAD_TIMEOUT_MS = 15_000;
const POLL_MS = 250;
const READY_TIMEOUT_MS = 120_000;
const HEALTH_REQUEST_TIMEOUT_MS = 2_000;
const STOP_TIMEOUT_MS = 10_000;
const SINGLE_SLOT = '1';
const LATEST = ':latest';

export interface OllamaControllerOptions {
  url: string;
  unloadTimeoutMs?: number;
  pollMs?: number;
}

export function createOllamaController(
  options: OllamaControllerOptions,
): Controller {
  const url = options.url.replace(/\/$/, '');
  const unloadTimeoutMs = options.unloadTimeoutMs ?? UNLOAD_TIMEOUT_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  let current: ModelSpec | undefined;

  async function api(path: string, body?: object) {
    const response = await fetch(url + path, {
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok)
      throw new Error(`Ollama ${path} answered ${response.status}`);
    return response.json();
  }
  const resident = async (): Promise<string[]> =>
    ((await api('/api/ps')).models as { name: string }[]).map(
      ({ name }) => name,
    );
  async function unloadAll() {
    for (const model of await resident())
      await api('/api/generate', { model, keep_alive: 0 });
    const deadline = Date.now() + unloadTimeoutMs;
    while ((await resident()).length) {
      if (Date.now() > deadline)
        throw new Error('Ollama did not unload the model in time');
      await delay(pollMs);
    }
  }

  return {
    async prepare(model) {
      const { models } = (await api('/api/tags')) as {
        models: { name: string }[];
      };
      if (
        !models.some(
          ({ name }) =>
            name === model.ollamaTag || name === model.ollamaTag + LATEST,
        )
      )
        throw new Error(
          `Ollama has no model "${model.ollamaTag}"; import it as described in RUNBOOK.md`,
        );
      await unloadAll();
      current = model;
    },
    async coldStart() {
      if (!current) throw new Error('prepare a model before coldStart');
      await unloadAll();
      return 0;
    },
    async stop() {
      current = undefined;
      await unloadAll().catch(() => undefined);
    },
  };
}

export function llamaServerArgs({
  gguf,
  port,
  settings,
  alias,
  chatTemplateFile,
}: {
  gguf: string;
  port: number;
  settings: BenchSettings;
  alias: string;
  /** Overrides the GGUF's own chat template (see ModelSpec). */
  chatTemplateFile?: string;
}) {
  return [
    '-m',
    gguf,
    '--alias',
    alias,
    '-c',
    String(settings.contextTokens),
    '-t',
    String(settings.threads),
    '-ngl',
    String(settings.gpu ? GPU_LAYERS_ALL : 0),
    '--host',
    LOOPBACK,
    '--port',
    String(port),
    '-np',
    SINGLE_SLOT,
    '--jinja',
    '--no-webui',
    ...(chatTemplateFile ? ['--chat-template-file', chatTemplateFile] : []),
  ];
}

export interface ChildLike {
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
}

export interface LlamaControllerOptions {
  bin: string;
  port: number;
  settings: BenchSettings;
  spawnProcess?: (bin: string, args: string[]) => ChildLike;
  readyTimeoutMs?: number;
  pollMs?: number;
}

export function createLlamaController(
  options: LlamaControllerOptions,
): Controller {
  const { bin, port, settings } = options;
  const spawnProcess =
    options.spawnProcess ??
    ((command: string, args: string[]) =>
      spawn(command, args, { stdio: 'ignore' }));
  const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const origin = `http://${LOOPBACK}:${port}`;
  let current: ModelSpec | undefined;
  let running: { child: ChildLike; exited: Promise<unknown> } | undefined;

  async function stop() {
    const process = running;
    running = undefined;
    if (!process) return;
    process.child.kill();
    const timedOut = Symbol('timeout');
    const result = await Promise.race([
      process.exited,
      delay(STOP_TIMEOUT_MS, timedOut),
    ]);
    if (result === timedOut) process.child.kill('SIGKILL');
  }

  async function start(model: ModelSpec) {
    const child = spawnProcess(
      bin,
      llamaServerArgs({
        gguf: model.ggufPath,
        port,
        settings,
        alias: model.key,
        chatTemplateFile: model.chatTemplatePath,
      }),
    );
    let exitCode: number | null | undefined;
    const exited = new Promise((resolve) =>
      child.once('exit', (code) => {
        exitCode = code;
        resolve(code);
      }),
    );
    running = { child, exited };
    const deadline = Date.now() + readyTimeoutMs;
    for (;;) {
      const ready = await fetch(origin + '/health', {
        signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
      })
        .then((response) => response.ok)
        .catch(() => false);
      if (ready) return;
      if (exitCode !== undefined) {
        running = undefined;
        throw new Error(`llama-server exited (code ${exitCode}) before ready`);
      }
      if (Date.now() > deadline) {
        await stop();
        throw new Error(`llama-server not ready after ${readyTimeoutMs} ms`);
      }
      await delay(pollMs);
    }
  }

  return {
    async prepare(model) {
      await stop();
      current = model;
      await start(model);
    },
    async coldStart() {
      if (!current) throw new Error('prepare a model before coldStart');
      const started = performance.now();
      await stop();
      await start(current);
      return Math.round(performance.now() - started);
    },
    stop,
  };
}
