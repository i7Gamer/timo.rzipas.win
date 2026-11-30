// Command line entry: node tests/ask/runtime-bench/cli.ts --help
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LOOPBACK } from '../../../services/ask/local-profile.ts';
import { loadFixtures, prepareCases, COLD_FIXTURES } from './cases.ts';
import {
  DEFAULT_BENCH_THREADS,
  DEFAULT_WARM_PASSES,
  MAX_BENCH_THREADS,
  MAX_OUTPUT_TOKENS,
  RUNTIMES,
  SHA256_ALGORITHM,
  SELECTOR_CONTEXT_TOKENS,
  type BenchSettings,
  type ModelSpec,
  type Runtime,
} from './config.ts';
import {
  createLlamaController,
  createOllamaController,
  type Controller,
} from './controllers.ts';
import { startFakeLlamaServer, startFakeOllama } from './fakes.ts';
import { renderMarkdown } from './report.ts';
import { runBenchmark, type BenchReport, type ModelProvenance } from './run.ts';

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
export const DEFAULT_LLAMA_PORT = 18_081;
export const DEFAULT_OUT_DIR = '.local-ask/runtime-bench';
export const DEFAULT_TAG_SMALL = 'qwen3:1.7b';
/** The Ollama library tag; its blob is the GGUF llama-server loads. */
export const DEFAULT_TAG_BIG = 'qwen3:4b-instruct-2507-q4_K_M';
/** Jinja copy of Ollama's qwen3:1.7b template (the 4B tag uses its GGUF's own). */
export const OLLAMA_1_7B_TEMPLATE = fileURLToPath(
  new URL('../../../deploy/llama/qwen3-1.7b-ollama.jinja', import.meta.url),
);
export const GPU_DEVICES = ['nvidia', 'vulkan'] as const;
export type GpuDevice = (typeof GPU_DEVICES)[number];
const GPU_PROBE = ['nvidia-smi', ['-L']] as const;
const DRY_RUN_GGUF = 'dry-run.gguf';
const DECIMAL = 10;
const FIRST_DUPLICATE = 2;

export const USAGE = `Usage: node tests/ask/runtime-bench/cli.ts [options]
  --llama-server-bin <path>  llama-server executable (required)
  --gguf-1.7b <path>         qwen3:1.7b GGUF (required)
  --gguf-4b <path>           Qwen3-4B-Instruct-2507 Q4_K_M GGUF (required)
  --ollama-url <url>         default ${DEFAULT_OLLAMA_URL}
  --ollama-tag-1.7b <tag>    default ${DEFAULT_TAG_SMALL}
  --ollama-tag-4b <tag>      default ${DEFAULT_TAG_BIG}
  --llama-port <port>        default ${DEFAULT_LLAMA_PORT}
  --threads <n>              CPU threads for both runtimes, default ${DEFAULT_BENCH_THREADS}
  --passes <n>               warm passes over all cases, default ${DEFAULT_WARM_PASSES}
  --max-cases <n>            replay only the first n warm cases (smoke run)
  --questions <file>         extra question set (repeatable)
  --gpu                      also run with GPU offload, if a GPU is detected
  --gpu-device <nvidia|vulkan>  GPU kind, default nvidia; vulkan skips nvidia-smi and implies --gpu
  --gpu-only                 run only the GPU-offload run (use a CUDA/Vulkan llama-server)
  --out <dir>                default ${DEFAULT_OUT_DIR}
  --dry-run                  use fake servers; needs no runtimes or files
  --help`;

export interface CliOptions {
  help: boolean;
  dryRun: boolean;
  gpu: boolean;
  gpuOnly: boolean;
  gpuDevice: GpuDevice;
  threads: number;
  passes: number;
  maxCases?: number;
  llamaPort: number;
  ollamaUrl: string;
  llamaServerBin?: string;
  gguf: { small?: string; big?: string };
  tags: { small: string; big: string };
  questions?: string[];
  out: string;
}

function positiveInt(name: string, value: string, max?: number) {
  const parsed = Number.parseInt(value, DECIMAL);
  if (!/^\d+$/.test(value) || parsed < 1 || (max !== undefined && parsed > max))
    throw new Error(
      `--${name} must be a whole number from 1${max ? ` to ${max}` : ''}`,
    );
  return parsed;
}

export function parseCli(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      help: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      gpu: { type: 'boolean' },
      'gpu-only': { type: 'boolean' },
      'gpu-device': { type: 'string' },
      threads: { type: 'string' },
      passes: { type: 'string' },
      'max-cases': { type: 'string' },
      'llama-port': { type: 'string' },
      'ollama-url': { type: 'string' },
      'llama-server-bin': { type: 'string' },
      'gguf-1.7b': { type: 'string' },
      'gguf-4b': { type: 'string' },
      'ollama-tag-1.7b': { type: 'string' },
      'ollama-tag-4b': { type: 'string' },
      questions: { type: 'string', multiple: true },
      out: { type: 'string' },
    },
    strict: true,
  });
  const gpuDevice = values['gpu-device'] ?? 'nvidia';
  if (!(GPU_DEVICES as readonly string[]).includes(gpuDevice))
    throw new Error(`--gpu-device must be one of ${GPU_DEVICES.join(', ')}`);
  return {
    help: values.help ?? false,
    dryRun: values['dry-run'] ?? false,
    gpu:
      (values.gpu ?? false) ||
      (values['gpu-only'] ?? false) ||
      values['gpu-device'] !== undefined,
    gpuOnly: values['gpu-only'] ?? false,
    gpuDevice: gpuDevice as GpuDevice,
    threads: values.threads
      ? positiveInt('threads', values.threads, MAX_BENCH_THREADS)
      : DEFAULT_BENCH_THREADS,
    passes: values.passes
      ? positiveInt('passes', values.passes)
      : DEFAULT_WARM_PASSES,
    maxCases: values['max-cases']
      ? positiveInt('max-cases', values['max-cases'])
      : undefined,
    llamaPort: values['llama-port']
      ? positiveInt('llama-port', values['llama-port'])
      : DEFAULT_LLAMA_PORT,
    ollamaUrl: values['ollama-url'] ?? DEFAULT_OLLAMA_URL,
    llamaServerBin: values['llama-server-bin'],
    gguf: { small: values['gguf-1.7b'], big: values['gguf-4b'] },
    tags: {
      small: values['ollama-tag-1.7b'] ?? DEFAULT_TAG_SMALL,
      big: values['ollama-tag-4b'] ?? DEFAULT_TAG_BIG,
    },
    questions: values.questions,
    out: values.out ?? DEFAULT_OUT_DIR,
  };
}

export type Exec = (
  command: string,
  args: readonly string[],
) => Promise<string>;

const execText: Exec = (command, args) =>
  new Promise((resolveText, reject) =>
    execFile(command, [...args], (error, stdout) =>
      error ? reject(error) : resolveText(stdout),
    ),
  );

/** True when `nvidia-smi -L` lists at least one GPU. */
export async function detectGpu(exec: Exec = execText): Promise<boolean> {
  try {
    return /GPU \d+/.test(await exec(GPU_PROBE[0], GPU_PROBE[1]));
  } catch {
    return false;
  }
}

export async function sha256File(path: string): Promise<string | null> {
  const hash = createHash(SHA256_ALGORITHM);
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** Digests as Ollama reports them, plus each GGUF's SHA-256. */
export async function gatherProvenance(
  models: readonly ModelSpec[],
  ollamaUrl: string,
  hashFile: (path: string) => Promise<string | null> = sha256File,
): Promise<ModelProvenance[]> {
  const tags: { name: string; digest: string }[] = await fetch(
    ollamaUrl.replace(/\/$/, '') + '/api/tags',
  )
    .then((response) => response.json())
    .then((body) => body.models ?? [])
    .catch(() => []);
  return Promise.all(
    models.map(async (model) => ({
      model: model.key,
      ollamaTag: model.ollamaTag,
      ollamaDigest:
        tags.find(
          ({ name }) =>
            name === model.ollamaTag || name === model.ollamaTag + ':latest',
        )?.digest ?? null,
      ggufPath: model.ggufPath,
      ggufSha256: await hashFile(model.ggufPath),
    })),
  );
}

export interface MainDeps {
  now?: () => Date;
  exec?: Exec;
  log?: (line: string) => void;
}

function requireFiles(options: CliOptions) {
  const missing = [
    ['--llama-server-bin', options.llamaServerBin],
    ['--gguf-1.7b', options.gguf.small],
    ['--gguf-4b', options.gguf.big],
  ].flatMap(([flag, path]) =>
    !path
      ? [`${flag} is required`]
      : existsSync(path)
        ? []
        : [`${flag}: no such file ${path}`],
  );
  if (missing.length) throw new Error(missing.join('\n'));
}

/**
 * What this invocation may claim: a dry run is synthetic; a run that replays
 * only some cases, or whose models are not identified by Ollama digest and
 * GGUF hash, is partial; only the rest is full-local.
 */
export function runKind({
  dryRun,
  maxCases,
  provenance,
}: {
  dryRun: boolean;
  maxCases: number | undefined;
  provenance: readonly Pick<ModelProvenance, 'ollamaDigest' | 'ggufSha256'>[];
}): RunKind {
  if (dryRun) return 'synthetic';
  const verified =
    provenance.length > 0 &&
    provenance.every(({ ollamaDigest, ggufSha256 }) =>
      Boolean(ollamaDigest && ggufSha256),
    );
  return maxCases !== undefined || !verified ? 'partial' : 'full-local';
}

/** A directory name no earlier run used: `<kind>-<time>-<mode>[-n]`. */
export function uniqueRunDir(
  out: string,
  kind: RunKind,
  mode: string,
  when: Date,
) {
  const base = join(
    out,
    `${kind}-${when.toISOString().replace(/[:.]/g, '-')}-${mode}`,
  );
  let candidate = base;
  for (let n = FIRST_DUPLICATE; existsSync(candidate); n++)
    candidate = `${base}-${n}`;
  return candidate;
}

/** Writes one run into a new directory; never touches an earlier run. */
function writeReport(dir: string, report: BenchReport) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'report.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  writeFileSync(join(dir, 'report.md'), renderMarkdown(report));
  return dir;
}

/** Runs the benchmark and returns the paths of the files it wrote. */
export async function main(
  argv: readonly string[],
  deps: MainDeps = {},
): Promise<string[]> {
  const log = deps.log ?? console.log;
  const options = parseCli(argv);
  if (options.help) {
    log(USAGE);
    return [];
  }
  if (!options.dryRun) requireFiles(options);
  const models: ModelSpec[] = [
    {
      key: 'qwen3-1.7b',
      ollamaTag: options.tags.small,
      ggufPath: options.gguf.small ?? DRY_RUN_GGUF,
      chatTemplatePath: OLLAMA_1_7B_TEMPLATE,
    },
    {
      key: 'qwen3-4b-2507',
      ollamaTag: options.tags.big,
      ggufPath: options.gguf.big ?? DRY_RUN_GGUF,
    },
  ];
  const fixtures = loadFixtures(options.questions?.map((p) => resolve(p)));
  const cases = prepareCases(fixtures).slice(0, options.maxCases);
  const coldCases = {
    en: prepareCases([COLD_FIXTURES.en])[0],
    de: prepareCases([COLD_FIXTURES.de])[0],
  };
  const fakes = options.dryRun
    ? await Promise.all([startFakeOllama(), startFakeLlamaServer()])
    : [];
  const upstreams: Record<Runtime, string> = fakes.length
    ? { ollama: fakes[0].origin, 'llama-server': fakes[1].origin }
    : {
        ollama: options.ollamaUrl,
        'llama-server': `http://${LOOPBACK}:${options.llamaPort}`,
      };
  const cpuMode = { gpu: false, suffix: 'cpu' };
  const gpuModes =
    options.gpu &&
    (options.gpuDevice === 'vulkan' || (await detectGpu(deps.exec)))
      ? [{ gpu: true, suffix: 'gpu' }]
      : [];
  const modes = options.gpuOnly ? gpuModes : [cpuMode, ...gpuModes];
  if (options.gpu && gpuModes.length === 0)
    log('No GPU detected (nvidia-smi); skipping the GPU run.');
  const provenance = options.dryRun
    ? []
    : await gatherProvenance(models, options.ollamaUrl);
  const kind = runKind({
    dryRun: options.dryRun,
    maxCases: options.maxCases,
    provenance,
  });
  const written: string[] = [];
  try {
    for (const mode of modes) {
      const settings: BenchSettings = {
        threads: options.threads,
        contextTokens: SELECTOR_CONTEXT_TOKENS,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        gpu: mode.gpu,
      };
      const dryController: Controller = {
        async prepare() {},
        async coldStart() {
          return 0;
        },
        async stop() {},
      };
      const controllers: Record<Runtime, Controller> = options.dryRun
        ? { ollama: dryController, 'llama-server': dryController }
        : {
            ollama: createOllamaController({ url: options.ollamaUrl }),
            'llama-server': createLlamaController({
              bin: options.llamaServerBin as string,
              port: options.llamaPort,
              settings,
            }),
          };
      const report = await runBenchmark({
        models,
        runtimes: RUNTIMES,
        settings,
        passes: options.passes,
        cases,
        coldCases,
        controllers,
        upstreams,
        provenance,
        kind,
        log,
      });
      written.push(
        writeReport(
          uniqueRunDir(
            resolve(options.out),
            kind,
            mode.suffix,
            (deps.now ?? (() => new Date()))(),
          ),
          report,
        ),
      );
      log(
        report.verdict?.line ??
          `${kind} run: no recommendation (not evidence). See ${written.at(-1)}.`,
      );
    }
  } finally {
    await Promise.all(fakes.map((fake) => fake.close()));
  }
  return written;
}

if (import.meta.main)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
