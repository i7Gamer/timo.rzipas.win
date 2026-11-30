// False greens the external review found: a bypassed or unmatched request
// ledger (R1), non-evidence runs overwriting or recommending (R2), and a
// latency win that comes from failing fast (R6).
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runKind,
  uniqueRunDir,
  main,
} from '../../../tests/ask/runtime-bench/cli.ts';
import {
  prepareCases,
  type CaseFixture,
} from '../../../tests/ask/runtime-bench/cases.ts';
import {
  SELECTOR_TIMEOUT_MS,
  type BenchSettings,
  type ModelSpec,
} from '../../../tests/ask/runtime-bench/config.ts';
import {
  startFakeLlamaServer,
  startFakeOllama,
} from '../../../tests/ask/runtime-bench/fakes.ts';
import {
  byLocale,
  summarize,
  type Sample,
} from '../../../tests/ask/runtime-bench/metrics.ts';
import { resolveGatewayTransport } from '../../../tests/ask/runtime-bench/redirect.ts';
import { renderMarkdown } from '../../../tests/ask/runtime-bench/report.ts';
import {
  runBenchmark,
  type Controller,
  type RunOptions,
} from '../../../tests/ask/runtime-bench/run.ts';
import {
  decideVerdict,
  type WarmStats,
} from '../../../tests/ask/runtime-bench/verdict.ts';

const TEST_TIMEOUT_MS = 60_000;
const FAST_MS = 100;
const SLOW_FAILURE_MS = SELECTOR_TIMEOUT_MS + 1_000;
const QUICK_FAILURE_MS = 5;
const SAMPLES = 10;
const PASSES = 1;
const THREADS = 8;
const CONTEXT = 2048;
const OUTPUT_CAP = 96;
const ENV_PORT = 1;
const OLD_P95 = 1_000;
const NEW_P95_SUCCESS_ONLY = 400;
const DEADLINE_P95 = SELECTOR_TIMEOUT_MS;
const LOW_COMPLETION = 0.8;

const sample = (overrides: Partial<Sample> = {}): Sample => ({
  id: 'case',
  locale: 'en',
  ms: FAST_MS,
  outcome: 'validated',
  correct: true,
  unsupported: false,
  ...overrides,
});

describe('R6 metrics: failures never improve latency', () => {
  it('reports the completion rate over every attempt', () => {
    const stats = summarize([
      sample(),
      sample({ outcome: 'timeout' }),
      sample({ outcome: 'invalid' }),
      sample({ outcome: 'error' }),
    ]);
    expect(stats.completionRate).toBe(0.25);
  });

  it('has no completion rate without attempts', () => {
    const stats = summarize([]);
    expect(stats.completionRate).toBeNull();
    expect(stats.allAttemptP95Ms).toBeNull();
  });

  it('charges a fast failure at least the deadline in the all-attempt p95', () => {
    const samples = [
      ...Array.from({ length: SAMPLES - 1 }, () => sample()),
      sample({ outcome: 'error', ms: QUICK_FAILURE_MS }),
    ];
    const stats = summarize(samples);
    expect(stats.p95Ms).toBe(FAST_MS);
    expect(stats.allAttemptP95Ms).toBe(SELECTOR_TIMEOUT_MS);
  });

  it('keeps a failure slower than the deadline at its raw time', () => {
    const stats = summarize([
      sample({ outcome: 'timeout', ms: SLOW_FAILURE_MS }),
    ]);
    expect(stats.allAttemptP95Ms).toBe(SLOW_FAILURE_MS);
  });

  it('charges an invalid answer like any other failure', () => {
    const stats = summarize([
      sample({ outcome: 'invalid', ms: QUICK_FAILURE_MS }),
    ]);
    expect(stats.allAttemptP95Ms).toBe(SELECTOR_TIMEOUT_MS);
  });

  it('takes the deadline as an argument', () => {
    const custom = 50;
    expect(
      summarize([sample({ outcome: 'error', ms: 1 })], custom).allAttemptP95Ms,
    ).toBe(custom);
    expect(
      byLocale([sample({ outcome: 'error', ms: 1, locale: 'de' })], custom).de
        .allAttemptP95Ms,
    ).toBe(custom);
  });
});

const stats = (overrides: Partial<WarmStats> = {}): WarmStats => {
  const base = { accuracy: 0.8, unsupported: 2, p95Ms: OLD_P95 };
  return {
    completionRate: 1,
    allAttemptP95Ms: overrides.p95Ms ?? base.p95Ms,
    ...base,
    ...overrides,
  };
};
const SMALL = 'ollama/qwen3-1.7b';
const BIG = 'ollama/qwen3-4b-2507';
const LL_SMALL = 'llama-server/qwen3-1.7b';

describe('R6 verdict: availability and all-attempt latency decide', () => {
  it('refuses a faster runtime that completes fewer requests', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [LL_SMALL]: stats({
        p95Ms: NEW_P95_SUCCESS_ONLY,
        allAttemptP95Ms: DEADLINE_P95,
        completionRate: LOW_COMPLETION,
      }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/completion/);
  });

  it('refuses on an availability drop even when all-attempt p95 is better', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [LL_SMALL]: stats({
        p95Ms: NEW_P95_SUCCESS_ONLY,
        allAttemptP95Ms: NEW_P95_SUCCESS_ONLY,
        completionRate: LOW_COMPLETION,
      }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/completion/);
  });

  it('judges the speedup on the all-attempt p95, not the success-only one', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [LL_SMALL]: stats({
        p95Ms: NEW_P95_SUCCESS_ONLY,
        allAttemptP95Ms: OLD_P95,
      }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/speedup/);
  });

  it('switches runtime on an equal completion rate and a real speedup', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [LL_SMALL]: stats({ p95Ms: NEW_P95_SUCCESS_ONLY }),
    });
    expect(verdict.runtime).toBe('llama-server');
  });

  it('does not switch when a completion rate is unknown', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [LL_SMALL]: stats({
        p95Ms: NEW_P95_SUCCESS_ONLY,
        completionRate: null,
      }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/completion rate n\/a/);
  });

  it('refuses 4B whose all-attempt p95 is over the limit', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [BIG]: stats({
        accuracy: 0.95,
        p95Ms: 1_000,
        allAttemptP95Ms: SELECTOR_TIMEOUT_MS,
      }),
    });
    expect(verdict.model).toBe('qwen3-1.7b');
    expect(verdict.reasons.join(' ')).toMatch(/p95/);
  });

  it('refuses 4B that completes fewer requests', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [BIG]: stats({ accuracy: 0.95, completionRate: LOW_COMPLETION }),
    });
    expect(verdict.model).toBe('qwen3-1.7b');
    expect(verdict.reasons.join(' ')).toMatch(/completion/);
  });

  it('keeps the success-only p95 as a diagnostic', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [LL_SMALL]: stats({ p95Ms: NEW_P95_SUCCESS_ONLY }),
    });
    expect(verdict.diagnostics.join(' ')).toContain(
      `ollama/qwen3-1.7b success-only p95 ${OLD_P95} ms`,
    );
    expect(verdict.diagnostics.join(' ')).toContain(
      `llama-server/qwen3-1.7b success-only p95 ${NEW_P95_SUCCESS_ONLY} ms`,
    );
  });

  it('shows n/a for a success-only p95 that was not measured', () => {
    const verdict = decideVerdict({
      [SMALL]: stats({ p95Ms: null }),
    });
    expect(verdict.diagnostics.join(' ')).toContain('success-only p95 n/a');
  });
});

describe('R1 transport', () => {
  it('intercepts the origin the gateway really calls', () => {
    expect(resolveGatewayTransport('ollama', 'http://10.0.0.5:11434/')).toBe(
      'http://10.0.0.5:11434',
    );
    expect(resolveGatewayTransport('ollama', 'http://10.0.0.5:11434')).toBe(
      'http://10.0.0.5:11434',
    );
  });

  it('refuses a runtime whose requests the adapter cannot translate', () => {
    expect(() => resolveGatewayTransport('llama-server', '')).toThrow(
      /ASK_MODEL_RUNTIME/,
    );
  });
});

const settings: BenchSettings = {
  threads: THREADS,
  contextTokens: CONTEXT,
  maxOutputTokens: OUTPUT_CAP,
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

describe(
  'R1 ledger: a run without matched evidence is rejected',
  { timeout: TEST_TIMEOUT_MS },
  () => {
    const closers: (() => Promise<void>)[] = [];
    afterEach(async () => {
      vi.unstubAllEnvs();
      vi.resetModules();
      await Promise.all(closers.splice(0).map((close) => close()));
    });

    const noop = async () => undefined;
    const controller: Controller = {
      prepare: noop,
      coldStart: async () => 0,
      stop: noop,
    };

    async function options(
      extra: Partial<RunOptions> = {},
    ): Promise<RunOptions> {
      const ollama = await startFakeOllama();
      const llama = await startFakeLlamaServer();
      closers.push(ollama.close, llama.close);
      const cases = prepareCases(fixtures);
      return {
        models: [small, big],
        runtimes: ['ollama', 'llama-server'],
        settings,
        passes: PASSES,
        cases,
        coldCases: { en: cases[0], de: cases[1] },
        controllers: { ollama: controller, 'llama-server': controller },
        upstreams: { ollama: ollama.origin, 'llama-server': llama.origin },
        ...extra,
      };
    }

    it('rejects a selector that bypasses the adapter (empty ledger)', async () => {
      await expect(
        runBenchmark(
          await options({ runtimes: ['ollama'], select: async () => null }),
        ),
      ).rejects.toThrow(/ledger.*ollama\/qwen3-1\.7b/i);
    });

    it('names the case that has no recorded request', async () => {
      const real = await options({ runtimes: ['ollama'], models: [small] });
      const { selectWithOllama } =
        await import('../../../services/ask/ollama.ts');
      let calls = 0;
      await expect(
        runBenchmark({
          ...real,
          select: async (...args) => {
            // Cold calls and the first warm case go through; the rest skip it.
            calls += 1;
            return calls <= 3 ? selectWithOllama(...args) : null;
          },
        }),
      ).rejects.toThrow(/flask-de/);
    });

    it('rejects combinations whose requests differ', async () => {
      const real = await options({ runtimes: ['ollama'] });
      const { selectWithOllama } =
        await import('../../../services/ask/ollama.ts');
      let model = 0;
      await expect(
        runBenchmark({
          ...real,
          select: async (question, ...rest) => {
            // The 4B combination (the second) asks something else.
            if (question === fixtures[0].question) model += 1;
            return selectWithOllama(
              model > 2 ? question + ' extra' : question,
              ...rest,
            );
          },
        }),
      ).rejects.toThrow(/differ/i);
    });

    it('is not bypassed by an exported ASK_OLLAMA_URL', async () => {
      const ollama = await startFakeOllama();
      closers.push(ollama.close);
      // The gateway reads this at import and would call it directly.
      vi.stubEnv('ASK_OLLAMA_URL', ollama.origin);
      vi.resetModules();
      const run = await import('../../../tests/ask/runtime-bench/run.ts');
      const cases = prepareCases(fixtures);
      const report = await run.runBenchmark({
        models: [small],
        runtimes: ['ollama'],
        settings,
        passes: PASSES,
        cases,
        coldCases: { en: cases[0], de: cases[1] },
        controllers: { ollama: controller, 'llama-server': controller },
        upstreams: { ollama: ollama.origin, 'llama-server': ollama.origin },
      });
      expect(report.combos[0].warm.all.validated).toBe(cases.length);
      expect(ollama.requests.length).toBeGreaterThan(0);
    });

    it('is not bypassed when ASK_OLLAMA_URL points at an unreachable port', async () => {
      const ollama = await startFakeOllama();
      closers.push(ollama.close);
      vi.stubEnv('ASK_OLLAMA_URL', `http://127.0.0.1:${ENV_PORT}`);
      vi.resetModules();
      const run = await import('../../../tests/ask/runtime-bench/run.ts');
      const cases = prepareCases(fixtures);
      const report = await run.runBenchmark({
        models: [small],
        runtimes: ['ollama'],
        settings,
        passes: PASSES,
        cases,
        coldCases: { en: cases[0], de: cases[1] },
        controllers: { ollama: controller, 'llama-server': controller },
        upstreams: { ollama: ollama.origin, 'llama-server': ollama.origin },
      });
      expect(report.combos[0].warm.all.validated).toBe(cases.length);
    });
  },
);

describe('R2 run kind and recommendation', { timeout: TEST_TIMEOUT_MS }, () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });
  const noop = async () => undefined;
  const controller: Controller = {
    prepare: noop,
    coldStart: async () => 0,
    stop: noop,
  };
  async function report(kind?: RunOptions['kind']) {
    const ollama = await startFakeOllama();
    const llama = await startFakeLlamaServer();
    closers.push(ollama.close, llama.close);
    const cases = prepareCases(fixtures);
    return runBenchmark({
      models: [small, big],
      runtimes: ['ollama', 'llama-server'],
      settings,
      passes: PASSES,
      cases,
      coldCases: { en: cases[0], de: cases[1] },
      controllers: { ollama: controller, 'llama-server': controller },
      upstreams: { ollama: ollama.origin, 'llama-server': llama.origin },
      kind,
    });
  }

  it('defaults to synthetic and gives no verdict', async () => {
    const result = await report();
    expect(result.kind).toBe('synthetic');
    expect(result.verdict).toBeNull();
    const markdown = renderMarkdown(result);
    expect(markdown).toContain('synthetic');
    expect(markdown).toContain('No recommendation');
    expect(markdown).not.toContain('Verdict:');
  });

  it('gives no verdict for a partial run', async () => {
    const result = await report('partial');
    expect(result.verdict).toBeNull();
    expect(renderMarkdown(result)).toContain('partial');
  });

  it('gives a verdict only for a full-local run', async () => {
    const result = await report('full-local');
    expect(result.kind).toBe('full-local');
    expect(result.verdict?.line).toMatch(/^Verdict: /);
    expect(renderMarkdown(result)).toContain(result.verdict!.line);
  });
});

describe('R2 run kind rules', () => {
  const verified = [
    { ollamaDigest: 'a', ggufSha256: 'b' },
    { ollamaDigest: 'c', ggufSha256: 'd' },
  ];
  it('is synthetic for a dry run, whatever else is true', () => {
    expect(
      runKind({ dryRun: true, maxCases: undefined, provenance: verified }),
    ).toBe('synthetic');
  });
  it('is partial when only some cases are replayed', () => {
    expect(runKind({ dryRun: false, maxCases: 3, provenance: verified })).toBe(
      'partial',
    );
  });
  it('is partial when a model digest or GGUF hash is unverified', () => {
    expect(
      runKind({
        dryRun: false,
        maxCases: undefined,
        provenance: [verified[0], { ollamaDigest: null, ggufSha256: 'd' }],
      }),
    ).toBe('partial');
    expect(
      runKind({
        dryRun: false,
        maxCases: undefined,
        provenance: [{ ollamaDigest: 'a', ggufSha256: null }, verified[1]],
      }),
    ).toBe('partial');
  });
  it('is partial without any provenance', () => {
    expect(
      runKind({ dryRun: false, maxCases: undefined, provenance: [] }),
    ).toBe('partial');
  });
  it('is full-local for a complete, verified local run', () => {
    expect(
      runKind({ dryRun: false, maxCases: undefined, provenance: verified }),
    ).toBe('full-local');
  });
});

describe('R2 run directories', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bench-runs-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const stamp = new Date('2026-03-04T05:06:07.890Z');

  it('names the directory by kind, time and mode', () => {
    expect(uniqueRunDir(dir, 'synthetic', 'cpu', stamp)).toBe(
      join(dir, 'synthetic-2026-03-04T05-06-07-890Z-cpu'),
    );
  });

  it('never reuses an existing directory', () => {
    const first = uniqueRunDir(dir, 'full-local', 'gpu', stamp);
    mkdirSync(first, { recursive: true });
    const second = uniqueRunDir(dir, 'full-local', 'gpu', stamp);
    mkdirSync(second, { recursive: true });
    expect(second).toBe(`${first}-2`);
    expect(uniqueRunDir(dir, 'full-local', 'gpu', stamp)).toBe(`${first}-3`);
  });

  it(
    'a dry run and a second run write separate, labelled directories',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const lines: string[] = [];
      const args = ['--dry-run', '--max-cases=3', `--out=${dir}`];
      const deps = { log: (l: string) => lines.push(l), now: () => stamp };
      const [first] = await main(args, deps);
      const [second] = await main(args, deps);
      expect(first).not.toBe(second);
      expect(first).toContain('synthetic-');
      const report = JSON.parse(
        readFileSync(join(first, 'report.json'), 'utf8'),
      );
      expect(report.kind).toBe('synthetic');
      expect(report.verdict).toBeNull();
      const markdown = readFileSync(join(first, 'report.md'), 'utf8');
      expect(markdown).toContain('No recommendation');
      expect(lines.join('\n')).not.toContain('Verdict:');
      expect(lines.join('\n')).toContain('synthetic');
    },
  );
});
