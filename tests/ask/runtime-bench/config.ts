// Constants shared by the runtime benchmark. Gateway values are imported, not
// copied, where the gateway exports them.
import {
  SELECTOR_CONTEXT_TOKENS,
  WARMUP_TIMEOUT_MS,
} from '../../../services/ask/ollama.ts';

export { SELECTOR_CONTEXT_TOKENS };

export const RUNTIMES = ['ollama', 'llama-server'] as const;
export type Runtime = (typeof RUNTIMES)[number];

export const MODEL_KEYS = ['qwen3-1.7b', 'qwen3-4b-2507'] as const;
export type ModelKey = (typeof MODEL_KEYS)[number];

/** The pinned gateway setup the verdict compares against. */
export const BASELINE_RUNTIME: Runtime = 'ollama';
export const BASELINE_MODEL: ModelKey = 'qwen3-1.7b';
export const CANDIDATE_RUNTIME: Runtime = 'llama-server';
export const CANDIDATE_MODEL: ModelKey = 'qwen3-4b-2507';

/** Output cap per selector request (the gateway's num_predict). */
export const MAX_OUTPUT_TOKENS = 96;
/**
 * The gateway's selector deadline (ASK_SELECTOR_TIMEOUT_MS default). Not
 * exported by services/ask/server.ts, so it is repeated here.
 */
export const SELECTOR_TIMEOUT_MS = 6_000;
/** A cold start may take longer; the gateway's own warm-up allows this. */
export const COLD_TIMEOUT_MS = WARMUP_TIMEOUT_MS;
/** CPU threads used when --threads is not given (5950X physical cores). */
export const DEFAULT_BENCH_THREADS = 16;
export const MAX_BENCH_THREADS = 256;
export const DEFAULT_WARM_PASSES = 1;
export const GPU_LAYERS_ALL = 99;

export const WARM_PERCENTILE = 0.95;

// Verdict thresholds (Timo's rules).
/** 4B must beat 1.7B accuracy by at least 5 percentage points. */
export const ACCURACY_GAIN_MIN = 0.05;
/** 4B must stay under this warm p95. */
export const WARM_P95_LIMIT_MS = 2_000;
/** llama-server must cut warm p95 by at least a quarter to count. */
export const SPEEDUP_MIN = 0.25;
/** llama-server may not lose any accuracy against Ollama. */
export const ACCURACY_LOSS_TOLERANCE = 0;

export const NS_PER_MS = 1_000_000;
export const SHA256_ALGORITHM = 'sha256';

export interface BenchSettings {
  threads: number;
  contextTokens: number;
  maxOutputTokens: number;
  /** False pins both runtimes to the CPU; true lets them offload to a GPU. */
  gpu: boolean;
}

export interface ModelSpec {
  key: ModelKey;
  /** Name Ollama knows the model by (imported from the shared GGUF). */
  ollamaTag: string;
  /** The one GGUF both runtimes load. */
  ggufPath: string;
  /**
   * Chat template for llama-server when Ollama renders this model with its own
   * Go template instead of the GGUF's, so both runtimes see the same prompt.
   */
  chatTemplatePath?: string;
}
