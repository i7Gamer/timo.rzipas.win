import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COLD_FIXTURES,
  loadFixtures,
  prepareCases,
  type CaseFixture,
} from '../../../tests/ask/runtime-bench/cases.ts';
import type {
  BenchSettings,
  ModelSpec,
} from '../../../tests/ask/runtime-bench/config.ts';
import {
  createLlamaController,
  createOllamaController,
  llamaServerArgs,
  type ChildLike,
} from '../../../tests/ask/runtime-bench/controllers.ts';
import {
  startFakeLlamaServer,
  startFakeOllama,
  type FakeMode,
  type FakeServer,
} from '../../../tests/ask/runtime-bench/fakes.ts';
import {
  GATEWAY_OLLAMA_ORIGIN,
  redirectFetch,
} from '../../../tests/ask/runtime-bench/redirect.ts';
import { renderMarkdown } from '../../../tests/ask/runtime-bench/report.ts';
import {
  runBenchmark,
  type BenchReport,
  type Controller,
} from '../../../tests/ask/runtime-bench/run.ts';

const settings: BenchSettings = {
  threads: 8,
  contextTokens: 2048,
  maxOutputTokens: 96,
  gpu: false,
};
const small: ModelSpec = {
  key: 'qwen3-1.7b',
  ollamaTag: 'qwen3:1.7b',
  ggufPath: 'small.gguf',
};
const big: ModelSpec = {
  key: 'qwen3-4b-2507',
  ollamaTag: 'qwen3-4b-bench',
  ggufPath: 'big.gguf',
};

describe('cases', () => {
  const flask: CaseFixture = {
    suite: 't',
    id: 'flask',
    locale: 'en',
    question: 'Which project used Flask?',
    status: 'answer',
    acceptableIds: [['spotify-python']],
  };

  it('keeps only questions that reach the model, with their evidence', () => {
    const cases = prepareCases([
      flask,
      {
        suite: 't',
        id: 'canada',
        locale: 'en',
        question: 'What is the capital of Canada?',
        status: 'unknown',
        acceptableIds: [[]],
      },
    ]);
    expect(cases.map(({ id }) => id)).toEqual(['flask']);
    expect(cases[0].candidates.length).toBeGreaterThan(0);
    expect(cases[0].turns).toEqual([]);
  });

  it('turns fixture history into chat turns', () => {
    const [prepared] = prepareCases([
      {
        ...flask,
        id: 'with-history',
        history: [{ question: 'Who is Timo?', answerIds: ['spotify-python'] }],
      },
    ]);
    expect(prepared.turns).toHaveLength(1);
    expect(prepared.turns[0].question).toBe('Who is Timo?');
  });

  it('names a case after its question when it has no id', () => {
    const { id: _id, ...unnamed } = flask;
    void _id;
    expect(prepareCases([unnamed])[0].id).toBe(
      't:en:Which project used Flask?',
    );
  });

  it('has a model-reaching cold case per language', () => {
    for (const locale of ['en', 'de'] as const) {
      expect(COLD_FIXTURES[locale].locale).toBe(locale);
      expect(prepareCases([COLD_FIXTURES[locale]])).toHaveLength(1);
    }
  });

  it('loads the sentinels and the dev set in both languages, once each', () => {
    const fixtures = loadFixtures();
    const keys = fixtures.map(({ locale, question }) => locale + question);
    expect(new Set(keys).size).toBe(keys.length);
    expect(fixtures.some(({ locale }) => locale === 'en')).toBe(true);
    expect(fixtures.some(({ locale }) => locale === 'de')).toBe(true);
    expect(fixtures.some(({ suite }) => suite === 'sentinel')).toBe(true);
    expect(prepareCases(fixtures).length).toBeGreaterThan(10);
  });

  it('rejects a question file that is not a reviewed set', () => {
    expect(() => loadFixtures(['tests/ask/runtime-bench/config.ts'])).toThrow();
  });
});

const UNUSED_PORT = 1;
/** A full fake benchmark run sends dozens of requests; the suite runs in parallel. */
const BENCHMARK_TEST_TIMEOUT_MS = 30_000;

describe('redirectFetch', () => {
  const restoreAll: (() => void)[] = [];
  afterEach(() => {
    restoreAll.splice(0).forEach((restore) => restore());
    vi.unstubAllGlobals();
  });

  it('sends gateway-origin requests to the adapter and restores fetch', async () => {
    const seen: string[] = [];
    const original = vi.fn<typeof fetch>(async (input) => {
      seen.push(input instanceof Request ? input.url : String(input));
      return new Response('{}');
    });
    vi.stubGlobal('fetch', original);
    const restore = redirectFetch(GATEWAY_OLLAMA_ORIGIN, 'http://127.0.0.1:1');
    restoreAll.push(restore);
    await fetch(GATEWAY_OLLAMA_ORIGIN + '/api/chat');
    await fetch(new URL(GATEWAY_OLLAMA_ORIGIN + '/api/tags'));
    await fetch(
      new Request(GATEWAY_OLLAMA_ORIGIN + '/api/ps', { method: 'GET' }),
    );
    await fetch('http://127.0.0.1:2/other');
    expect(seen).toEqual([
      'http://127.0.0.1:1/api/chat',
      'http://127.0.0.1:1/api/tags',
      'http://127.0.0.1:1/api/ps',
      'http://127.0.0.1:2/other',
    ]);
    restore();
    await fetch(GATEWAY_OLLAMA_ORIGIN + '/api/chat');
    expect(seen.at(-1)).toBe(GATEWAY_OLLAMA_ORIGIN + '/api/chat');
  });
});

describe('Ollama controller', () => {
  const open: FakeServer[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((fake) => fake.close()));
  });
  async function fake() {
    const server = await startFakeOllama();
    open.push(server);
    return server;
  }

  it('checks the model exists and unloads whatever else is resident', async () => {
    const server = await fake();
    server.loaded = true;
    const controller = createOllamaController({ url: server.origin });
    await controller.prepare(small);
    expect(server.loaded).toBe(false);
  });

  it('accepts a :latest tag', async () => {
    const server = await fake();
    const controller = createOllamaController({ url: server.origin });
    await controller.prepare({ ...small, ollamaTag: 'qwen3' });
  });

  it('fails with a runbook hint when the model is not imported', async () => {
    const controller = createOllamaController({ url: (await fake()).origin });
    await expect(controller.prepare(big)).rejects.toThrow(/RUNBOOK/);
  });

  it('fails when Ollama is unreachable', async () => {
    const server = await fake();
    await server.close();
    const controller = createOllamaController({ url: server.origin });
    await expect(controller.prepare(small)).rejects.toThrow();
  });

  it('fails when the model catalogue is refused', async () => {
    const server = await fake();
    const controller = createOllamaController({
      url: server.origin + '/missing',
    });
    await expect(controller.prepare(small)).rejects.toThrow(/Ollama/);
  });

  it('unloads for a cold start without counting load time outside the request', async () => {
    const server = await fake();
    const controller = createOllamaController({ url: server.origin });
    await controller.prepare(small);
    server.loaded = true;
    expect(await controller.coldStart()).toBe(0);
    expect(server.loaded).toBe(false);
  });

  it('gives up when the model will not unload', async () => {
    const server = await fake();
    const controller = createOllamaController({
      url: server.origin,
      unloadTimeoutMs: 50,
      pollMs: 10,
    });
    await controller.prepare(small);
    server.loaded = true;
    // A model that ignores keep_alive=0 stays resident.
    const original = server.unload;
    server.unload = () => undefined;
    await expect(controller.coldStart()).rejects.toThrow(/unload/);
    server.unload = original;
  });

  it('stop unloads the model', async () => {
    const server = await fake();
    const controller = createOllamaController({ url: server.origin });
    await controller.prepare(small);
    server.loaded = true;
    await controller.stop();
    expect(server.loaded).toBe(false);
  });
});

describe('llama-server controller', () => {
  const open: FakeServer[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((fake) => fake.close()));
  });

  function fakeChild() {
    const child = new EventEmitter() as EventEmitter & ChildLike;
    child.kill = vi.fn(() => {
      queueMicrotask(() => child.emit('exit', null));
      return true;
    });
    return child;
  }

  it('launches with the same context, threads and CPU-only layers', () => {
    expect(
      llamaServerArgs({ gguf: 'a.gguf', port: 8091, settings, alias: 'm' }),
    ).toEqual([
      '-m',
      'a.gguf',
      '--alias',
      'm',
      '-c',
      '2048',
      '-t',
      '8',
      '-ngl',
      '0',
      '--host',
      '127.0.0.1',
      '--port',
      '8091',
      '-np',
      '1',
      '--jinja',
      '--no-webui',
    ]);
  });

  it('adds a chat template file only when one is given', () => {
    const args = llamaServerArgs({
      gguf: 'a.gguf',
      port: 1,
      settings,
      alias: 'm',
      chatTemplateFile: 't.jinja',
    });
    expect(args.slice(-2)).toEqual(['--chat-template-file', 't.jinja']);
    expect(
      llamaServerArgs({ gguf: 'a.gguf', port: 1, settings, alias: 'm' }),
    ).not.toContain('--chat-template-file');
  });

  it('launches a model with its own chat template', async () => {
    const { controller, spawnProcess } = await setup();
    await controller.prepare({ ...small, chatTemplatePath: 'own.jinja' });
    expect(spawnProcess).toHaveBeenCalledWith(
      'llama-server',
      expect.arrayContaining(['--chat-template-file', 'own.jinja']),
    );
  });

  it('offloads all layers for the GPU run', () => {
    const args = llamaServerArgs({
      gguf: 'a.gguf',
      port: 1,
      settings: { ...settings, gpu: true },
      alias: 'm',
    });
    expect(args[args.indexOf('-ngl') + 1]).toBe('99');
  });

  async function setup(spawnImpl?: () => ChildLike) {
    const server = await startFakeLlamaServer();
    open.push(server);
    const child = fakeChild();
    const spawnProcess = vi.fn(spawnImpl ?? (() => child));
    const controller = createLlamaController({
      bin: 'llama-server',
      port: Number(new URL(server.origin).port),
      settings,
      spawnProcess,
      readyTimeoutMs: 500,
      pollMs: 10,
    });
    return { server, child, spawnProcess, controller };
  }

  it('starts the process for the model and stops the previous one', async () => {
    const { controller, spawnProcess, child } = await setup();
    await controller.prepare(small);
    expect(spawnProcess).toHaveBeenCalledWith(
      'llama-server',
      expect.arrayContaining(['-m', 'small.gguf', '--alias', 'qwen3-1.7b']),
    );
    await controller.prepare(big);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });

  it('restarts for a cold start and reports the load time', async () => {
    const { controller, spawnProcess } = await setup();
    await controller.prepare(small);
    const loadMs = await controller.coldStart();
    expect(loadMs).toBeGreaterThanOrEqual(0);
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });

  it('cannot cold start before a model is prepared', async () => {
    const { controller } = await setup();
    await expect(controller.coldStart()).rejects.toThrow(/prepare/);
  });

  it('stop kills the process once and is safe to repeat', async () => {
    const { controller, child } = await setup();
    await controller.prepare(small);
    await controller.stop();
    await controller.stop();
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('fails when the process exits before it is ready', async () => {
    const dying = fakeChild();
    // Nothing listens on the unused port, so only the exit can end the wait.
    const controller = createLlamaController({
      bin: 'llama-server',
      port: UNUSED_PORT,
      settings,
      spawnProcess: () => {
        setTimeout(() => dying.emit('exit', 1), 0);
        return dying;
      },
      readyTimeoutMs: 500,
      pollMs: 10,
    });
    await expect(controller.prepare(small)).rejects.toThrow(/exited/);
  });

  it('fails when the server never becomes healthy', async () => {
    const { controller, server } = await setup();
    await server.close();
    await expect(controller.prepare(small)).rejects.toThrow(/not ready/);
  });

  it('keeps waiting while the server answers 503 and fails after the timeout', async () => {
    const { controller, server } = await setup();
    const real = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Parameters<typeof fetch>[0]) =>
        String(input).startsWith(server.origin)
          ? new Response('loading', { status: 503 })
          : real(input),
      ),
    );
    await expect(controller.prepare(small)).rejects.toThrow(/not ready/);
    vi.unstubAllGlobals();
  });
});

describe(
  'runBenchmark against fake runtimes',
  { timeout: BENCHMARK_TEST_TIMEOUT_MS },
  () => {
    const closers: (() => Promise<void>)[] = [];
    afterEach(async () => {
      await Promise.all(closers.splice(0).map((close) => close()));
    });

    const fixtures: CaseFixture[] = [
      {
        suite: 't',
        id: 'flask-en',
        locale: 'en',
        question: 'Which project used Flask?',
        status: 'answer',
        acceptableIds: [['spotify-python']],
      },
      {
        suite: 't',
        id: 'flask-de',
        locale: 'de',
        question: 'In welchem Projekt hat Timo Python und Flask eingesetzt?',
        status: 'answer',
        acceptableIds: [['spotify-python']],
      },
    ];
    const cases = prepareCases(fixtures);
    const coldCases = { en: cases[0], de: cases[1] };

    async function run(
      mode: FakeMode = 'ok',
      extra: Partial<Parameters<typeof runBenchmark>[0]> = {},
    ) {
      const ollama = await startFakeOllama({ mode, coldExtraMs: 20 });
      const llama = await startFakeLlamaServer({ mode, coldExtraMs: 20 });
      closers.push(ollama.close, llama.close);
      const noop = async () => undefined;
      const controllers: Record<'ollama' | 'llama-server', Controller> = {
        ollama: {
          prepare: noop,
          coldStart: async () => {
            ollama.unload();
            return 0;
          },
          stop: noop,
        },
        'llama-server': {
          prepare: noop,
          coldStart: async () => {
            llama.unload();
            return 7;
          },
          stop: noop,
        },
      };
      const report = await runBenchmark({
        models: [small, big],
        runtimes: ['ollama', 'llama-server'],
        settings,
        passes: 2,
        cases,
        coldCases,
        controllers,
        upstreams: { ollama: ollama.origin, 'llama-server': llama.origin },
        now: () => new Date('2026-01-02T03:04:05.000Z'),
        ...extra,
      });
      return { report, ollama, llama };
    }
    // The default run is shared: several tests only read its report.
    let shared: ReturnType<typeof run> | undefined;
    const defaultRun = () => (shared ??= run());
    const combo = (report: BenchReport, runtime: string, model: string) =>
      report.combos.find((c) => c.runtime === runtime && c.model === model)!;

    it('measures every runtime × model with the same requests', async () => {
      const { report, ollama, llama } = await defaultRun();
      expect(report.combos.map((c) => `${c.runtime}/${c.model}`)).toEqual([
        'ollama/qwen3-1.7b',
        'ollama/qwen3-4b-2507',
        'llama-server/qwen3-1.7b',
        'llama-server/qwen3-4b-2507',
      ]);
      expect(report.settings).toEqual(settings);
      expect(report.generatedAt).toBe('2026-01-02T03:04:05.000Z');
      expect(report.passes).toBe(2);
      expect(report.caseCounts).toEqual({ en: 1, de: 1, all: 2 });
      expect(report.requestsIdentical).toBe(true);
      for (const c of report.combos) {
        expect(c.warm.all.n).toBe(4);
        expect(c.warm.en.n).toBe(2);
        expect(c.warm.de.n).toBe(2);
        expect(c.warm.all.validated).toBe(4);
        expect(c.warm.all.timeouts).toBe(0);
        expect(c.cold.en.outcome).toBe('validated');
        expect(c.cold.de.outcome).toBe('validated');
      }
      // Per combination: 2 cold + 2 warm passes of 2 cases.
      expect(ollama.requests).toHaveLength(2 * 6);
      expect(llama.requests).toHaveLength(2 * 6);
      expect(
        (ollama.requests[0] as { options: { num_thread: number } }).options
          .num_thread,
      ).toBe(8);
    });

    it('adds the controller load time to a cold sample', async () => {
      const { report } = await defaultRun();
      const cold = combo(report, 'llama-server', 'qwen3-1.7b').cold;
      expect(cold.en.loadMs).toBe(7);
      expect(cold.en.ms).toBeGreaterThanOrEqual(7 + 20);
      expect(combo(report, 'ollama', 'qwen3-1.7b').cold.en.loadMs).toBe(0);
      expect(cold.worstMs).toBe(Math.max(cold.en.ms, cold.de.ms));
      expect(cold.en.withinDeadline).toBe(true);
    });

    it('scores a correct answer and an unsupported one', async () => {
      const { report } = await defaultRun();
      const { warm } = combo(report, 'ollama', 'qwen3-1.7b');
      expect(warm.all.correct + warm.all.unsupported).toBeGreaterThan(0);
      expect(warm.all.accuracy).toBe(warm.all.correct / 4);
    });

    it('records a reply that never comes as a timeout at the deadline', async () => {
      const { report } = await run('hang', {
        selectorTimeoutMs: 80,
        coldTimeoutMs: 80,
        passes: 1,
      });
      for (const c of report.combos) {
        expect(c.warm.all.timeouts).toBe(2);
        expect(c.warm.all.validated).toBe(0);
        expect(c.warm.all.p95Ms).toBeNull();
        expect(c.cold.en.outcome).toBe('timeout');
        expect(c.cold.en.withinDeadline).toBe(false);
      }
    });

    it.each(['invalid-json', 'schema-violation'] as const)(
      'records %s as an invalid answer, not a timeout',
      async (mode) => {
        const { report } = await run(mode, { passes: 1 });
        for (const c of report.combos) {
          expect(c.warm.all.invalid).toBe(2);
          expect(c.warm.all.timeouts).toBe(0);
          expect(c.warm.all.accuracy).toBe(0);
        }
      },
    );

    it('records a cut-off reply as invalid', async () => {
      const { report } = await run('truncated', { passes: 1 });
      expect(combo(report, 'ollama', 'qwen3-1.7b').warm.all.invalid).toBe(2);
    });

    it('records a failing runtime as an error', async () => {
      const { report } = await run('http-error', { passes: 1 });
      for (const c of report.combos) expect(c.warm.all.errors).toBe(2);
    });

    it('flags requests that differ between combinations', async () => {
      let calls = 0;
      await expect(
        run('ok', {
          passes: 1,
          cases: cases.map((c) => ({ ...c })),
          select: async (...args) => {
            // A selector that perturbs the prompt on later runs.
            calls += 1;
            const { selectWithOllama } =
              await import('../../../services/ask/ollama.ts');
            const [question, ...rest] = args;
            return selectWithOllama(
              calls > 6 ? question + ' extra' : question,
              ...rest,
            );
          },
        }),
      ).rejects.toThrow(/differs from/);
    });

    it('restores fetch and stops controllers afterwards', async () => {
      const before = globalThis.fetch;
      const stop = vi.fn(async () => undefined);
      const { ollama } = await run('ok', {
        passes: 1,
        runtimes: ['ollama'],
        models: [small],
      });
      expect(globalThis.fetch).toBe(before);
      expect(ollama.requests.length).toBeGreaterThan(0);
      expect(stop).not.toHaveBeenCalled();
    });

    it('stops the controller even when preparing fails', async () => {
      const ollama = await startFakeOllama();
      closers.push(ollama.close);
      const stop = vi.fn(async () => undefined);
      const before = globalThis.fetch;
      await expect(
        runBenchmark({
          models: [small],
          runtimes: ['ollama'],
          settings,
          passes: 1,
          cases,
          coldCases,
          controllers: {
            ollama: {
              prepare: async () => {
                throw new Error('missing model');
              },
              coldStart: async () => 0,
              stop,
            },
            'llama-server': {
              prepare: async () => undefined,
              coldStart: async () => 0,
              stop: async () => undefined,
            },
          },
          upstreams: { ollama: ollama.origin, 'llama-server': ollama.origin },
        }),
      ).rejects.toThrow('missing model');
      expect(stop).toHaveBeenCalled();
      expect(globalThis.fetch).toBe(before);
    });

    it('applies the verdict and renders a Markdown table', async () => {
      const { report } = await run('ok', {
        passes: 1,
        kind: 'full-local',
      });
      const line = report.verdict?.line ?? '';
      expect(line).toMatch(/^Verdict: /);
      const markdown = renderMarkdown(report);
      expect(markdown).toContain(line);
      expect(markdown).toContain('| ollama | qwen3-1.7b | en |');
      expect(markdown).toContain('| llama-server | qwen3-4b-2507 | all |');
      expect(markdown).toContain('threads 8');
      expect(markdown).toContain('CPU only');
      expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    });

    it('renders n/a for missing timings and names the GPU run', async () => {
      const { report } = await run('hang', {
        selectorTimeoutMs: 50,
        coldTimeoutMs: 50,
        passes: 1,
        settings: { ...settings, gpu: true },
      });
      const markdown = renderMarkdown(report);
      expect(markdown).toContain('n/a');
      expect(markdown).toContain('GPU offload');
    });
  },
);
