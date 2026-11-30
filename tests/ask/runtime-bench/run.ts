// Runs every runtime × model combination: cold start, then warm passes, each
// request built by the gateway's own selector and validated by its own
// decision code, but sent through the adapter.
import { createHash } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { validateResult } from '../../../src/lib/ask/catalog.ts';
import { corpusVersion } from '../../../src/lib/ask/version.ts';
import {
  MODEL,
  MODEL_DIGEST,
  selectWithOllama,
  setOllamaCallListener,
} from '../../../services/ask/ollama.ts';
import { askModel, type SelectFacts } from '../../../services/ask/selection.ts';
import { createAdapter } from './adapter.ts';
import type { BenchCase } from './cases.ts';
import {
  COLD_TIMEOUT_MS,
  SELECTOR_TIMEOUT_MS,
  SHA256_ALGORITHM,
  type BenchSettings,
  type ModelSpec,
  type Runtime,
} from './config.ts';
import type { Controller } from './controllers.ts';
import {
  byLocale,
  classifyAnswer,
  outcomeOfError,
  type BenchLocale,
  type GroupStats,
  type Outcome,
  type Sample,
} from './metrics.ts';
import { GATEWAY_OLLAMA_ORIGIN, redirectFetch } from './redirect.ts';
import { decideVerdict, resultKey, type Verdict } from './verdict.ts';

export type { Controller };

const BYTES_PER_GB = 1024 ** 3;
const PRECISION_DIGITS = 3;

export interface ColdResult {
  ms: number;
  /** Time the controller spent loading outside the request. */
  loadMs: number;
  outcome: Outcome;
  correct: boolean;
  /** Validated within the gateway's selector deadline. */
  withinDeadline: boolean;
}

/** What was actually loaded: pins for audit, not used to gate the run. */
export interface ModelProvenance {
  model: ModelSpec['key'];
  ollamaTag: string;
  /** Digest from Ollama /api/tags (what ASK_OLLAMA_MODEL_DIGEST would pin). */
  ollamaDigest: string | null;
  ggufPath: string;
  /** SHA-256 of the one GGUF both runtimes load. */
  ggufSha256: string | null;
}

export interface ComboResult {
  runtime: Runtime;
  model: ModelSpec['key'];
  ggufPath: string;
  ollamaTag: string;
  cold: { en: ColdResult; de: ColdResult; worstMs: number };
  warm: { en: GroupStats; de: GroupStats; all: GroupStats };
  samples: Sample[];
}

export interface BenchReport {
  generatedAt: string;
  host: { cpu: string; logicalCpus: number; memoryGb: number; node: string };
  settings: BenchSettings;
  deadlines: { selectorMs: number; coldMs: number };
  passes: number;
  caseCounts: { en: number; de: number; all: number };
  /** Every combination received byte-identical gateway requests. */
  requestsIdentical: boolean;
  requestSetSha256: string;
  models: ModelProvenance[];
  combos: ComboResult[];
  verdict: Verdict;
}

export interface RunOptions {
  models: readonly ModelSpec[];
  runtimes: readonly Runtime[];
  settings: BenchSettings;
  passes: number;
  cases: readonly BenchCase[];
  coldCases: Record<BenchLocale, BenchCase>;
  controllers: Record<Runtime, Controller>;
  /** Origin of each runtime's HTTP API. */
  upstreams: Record<Runtime, string>;
  selectorTimeoutMs?: number;
  coldTimeoutMs?: number;
  provenance?: ModelProvenance[];
  select?: SelectFacts;
  now?: () => Date;
  log?: (line: string) => void;
}

/** Runs one case through the gateway's selector and decision validation. */
async function runCase(
  benchCase: BenchCase,
  select: SelectFacts,
  timeoutMs: number,
): Promise<Sample> {
  const signal = AbortSignal.timeout(timeoutMs);
  let modelReplied = false;
  setOllamaCallListener(() => {
    modelReplied = true;
  });
  const start = performance.now();
  let outcome: Outcome;
  let scored = { correct: false, unsupported: false };
  try {
    const result = await askModel(
      select,
      benchCase.question,
      benchCase.locale,
      benchCase.candidates,
      signal,
      benchCase.turns,
      benchCase.compound,
    );
    if (result && validateResult(result, benchCase.locale, corpusVersion)) {
      outcome = 'validated';
      scored = classifyAnswer(benchCase, result);
    } else outcome = 'invalid';
  } catch (error) {
    // A reply that arrived but could not be used is invalid model output; a
    // failure with no reply is the transport or the deadline.
    outcome = signal.aborted
      ? 'timeout'
      : modelReplied
        ? 'invalid'
        : outcomeOfError(error);
  } finally {
    setOllamaCallListener(undefined);
  }
  return {
    id: benchCase.id,
    locale: benchCase.locale,
    ms: performance.now() - start,
    outcome,
    ...scored,
  };
}

async function runCombo(
  runtime: Runtime,
  model: ModelSpec,
  options: RunOptions,
) {
  const { settings, controllers, cases, coldCases, passes } = options;
  const select = options.select ?? selectWithOllama;
  const selectorMs = options.selectorTimeoutMs ?? SELECTOR_TIMEOUT_MS;
  const coldMs = options.coldTimeoutMs ?? COLD_TIMEOUT_MS;
  const controller = controllers[runtime];
  const hashes: Record<string, string[]> = {};
  let recordFor: string | undefined;
  const adapter = await createAdapter({
    runtime,
    upstream: options.upstreams[runtime],
    model: runtime === 'ollama' ? model.ollamaTag : model.key,
    settings,
    advertise: { name: MODEL, digest: MODEL_DIGEST },
    onRequest: (hash) => {
      if (recordFor) (hashes[recordFor] ??= []).push(hash);
    },
  });
  const restoreFetch = redirectFetch(GATEWAY_OLLAMA_ORIGIN, adapter.origin);
  try {
    await controller.prepare(model);
    const cold = {} as Record<BenchLocale, ColdResult>;
    for (const locale of ['en', 'de'] as const) {
      const loadMs = await controller.coldStart();
      const sample = await runCase(coldCases[locale], select, coldMs);
      cold[locale] = {
        ms: sample.ms + loadMs,
        loadMs,
        outcome: sample.outcome,
        correct: sample.correct,
        withinDeadline:
          sample.outcome === 'validated' && sample.ms + loadMs <= selectorMs,
      };
    }
    const samples: Sample[] = [];
    for (let pass = 0; pass < passes; pass++)
      for (const benchCase of cases) {
        recordFor = pass === 0 ? benchCase.id : undefined;
        samples.push(await runCase(benchCase, select, selectorMs));
      }
    recordFor = undefined;
    const warm = byLocale(samples);
    options.log?.(
      `${runtime}/${model.key}: warm p95 ${warm.all.p95Ms === null ? 'n/a' : Math.round(warm.all.p95Ms)} ms, ` +
        `${warm.all.timeouts} timeouts, accuracy ${warm.all.accuracy === null ? 'n/a' : warm.all.accuracy.toFixed(PRECISION_DIGITS)}`,
    );
    const result: ComboResult = {
      runtime,
      model: model.key,
      ggufPath: model.ggufPath,
      ollamaTag: model.ollamaTag,
      cold: {
        ...cold,
        worstMs: Math.max(cold.en.ms, cold.de.ms),
      } as ComboResult['cold'],
      warm,
      samples,
    };
    return { result, hashes };
  } finally {
    restoreFetch();
    await adapter.close();
    await controller.stop().catch(() => undefined);
  }
}

export async function runBenchmark(options: RunOptions): Promise<BenchReport> {
  const combos: ComboResult[] = [];
  const hashSets: string[] = [];
  for (const runtime of options.runtimes)
    for (const model of options.models) {
      const { result, hashes } = await runCombo(runtime, model, options);
      combos.push(result);
      hashSets.push(JSON.stringify(hashes));
    }
  const warm = Object.fromEntries(
    combos.map(({ runtime, model, warm: stats }) => [
      resultKey(runtime, model),
      {
        accuracy: stats.all.accuracy,
        unsupported: stats.all.unsupported,
        p95Ms: stats.all.p95Ms,
      },
    ]),
  );
  const count = (locale: BenchLocale) =>
    options.cases.filter((benchCase) => benchCase.locale === locale).length;
  const [cpu] = cpus();
  return {
    generatedAt: (options.now ?? (() => new Date()))().toISOString(),
    host: {
      cpu: cpu?.model ?? 'unknown',
      logicalCpus: cpus().length,
      memoryGb: Math.round(totalmem() / BYTES_PER_GB),
      node: process.version,
    },
    settings: options.settings,
    deadlines: {
      selectorMs: options.selectorTimeoutMs ?? SELECTOR_TIMEOUT_MS,
      coldMs: options.coldTimeoutMs ?? COLD_TIMEOUT_MS,
    },
    passes: options.passes,
    caseCounts: { en: count('en'), de: count('de'), all: options.cases.length },
    requestsIdentical: hashSets.every((set) => set === hashSets[0]),
    requestSetSha256: createHash(SHA256_ALGORITHM)
      .update(hashSets[0] ?? '')
      .digest('hex'),
    models: options.provenance ?? [],
    combos,
    verdict: decideVerdict(warm),
  };
}
