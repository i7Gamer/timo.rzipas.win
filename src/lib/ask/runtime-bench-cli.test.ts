import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_LLAMA_PORT,
  DEFAULT_OUT_DIR,
  DEFAULT_TAG_BIG,
  DEFAULT_TAG_SMALL,
  OLLAMA_1_7B_TEMPLATE,
  USAGE,
  detectGpu,
  gatherProvenance,
  sha256File,
  main,
  parseCli,
} from '../../../tests/ask/runtime-bench/cli.ts';
import { startFakeOllama } from '../../../tests/ask/runtime-bench/fakes.ts';
import {
  DEFAULT_BENCH_THREADS,
  DEFAULT_WARM_PASSES,
} from '../../../tests/ask/runtime-bench/config.ts';

const DRY_RUN_TIMEOUT_MS = 120_000;
const THREADS = 8;
const PASSES = 2;
const PORT = 19_000;
const MAX_CASES = 1;

describe('runtime parity', () => {
  it('pins the 4B Ollama library tag', () => {
    expect(DEFAULT_TAG_BIG).toBe('qwen3:4b-instruct-2507-q4_K_M');
  });

  it('ships the Ollama 1.7B prompt template for llama-server', () => {
    const template = readFileSync(OLLAMA_1_7B_TEMPLATE, 'utf8');
    expect(template).toContain(' /no_think');
    expect(template).toContain(String.raw`<think>\n\n</think>\n\n`);
  });
});

describe('parseCli', () => {
  it('uses defaults', () => {
    const options = parseCli([]);
    expect(options).toMatchObject({
      help: false,
      dryRun: false,
      gpu: false,
      threads: DEFAULT_BENCH_THREADS,
      passes: DEFAULT_WARM_PASSES,
      llamaPort: DEFAULT_LLAMA_PORT,
      out: DEFAULT_OUT_DIR,
      tags: { small: DEFAULT_TAG_SMALL, big: DEFAULT_TAG_BIG },
    });
  });

  it('reads every flag', () => {
    const options = parseCli([
      '--help',
      '--dry-run',
      '--gpu',
      `--threads=${THREADS}`,
      `--passes=${PASSES}`,
      `--llama-port=${PORT}`,
      '--ollama-url=http://h:1',
      '--llama-server-bin=bin',
      '--gguf-1.7b=a.gguf',
      '--gguf-4b=b.gguf',
      '--ollama-tag-1.7b=x',
      '--ollama-tag-4b=y',
      '--questions=q1.json',
      '--questions=q2.json',
      '--out=o',
    ]);
    expect(options).toEqual({
      help: true,
      dryRun: true,
      gpu: true,
      gpuOnly: false,
      gpuDevice: 'nvidia',
      maxCases: undefined,
      threads: THREADS,
      passes: PASSES,
      llamaPort: PORT,
      ollamaUrl: 'http://h:1',
      llamaServerBin: 'bin',
      gguf: { small: 'a.gguf', big: 'b.gguf' },
      tags: { small: 'x', big: 'y' },
      questions: ['q1.json', 'q2.json'],
      out: 'o',
    });
  });

  it('--gpu-only implies --gpu', () => {
    expect(parseCli(['--gpu-only'])).toMatchObject({
      gpu: true,
      gpuOnly: true,
    });
    expect(parseCli(['--gpu'])).toMatchObject({ gpu: true, gpuOnly: false });
    expect(parseCli([])).toMatchObject({ gpu: false, gpuOnly: false });
  });

  it('--gpu-device implies --gpu and rejects unknown devices', () => {
    expect(parseCli(['--gpu-device=vulkan'])).toMatchObject({
      gpu: true,
      gpuDevice: 'vulkan',
    });
    expect(parseCli(['--gpu'])).toMatchObject({ gpuDevice: 'nvidia' });
    expect(() => parseCli(['--gpu-device=rocm'])).toThrow(/--gpu-device/);
  });

  it('reads the case limit and leaves it unset by default', () => {
    expect(parseCli([`--max-cases=${MAX_CASES}`]).maxCases).toBe(MAX_CASES);
    expect(parseCli([]).maxCases).toBeUndefined();
    expect(() => parseCli(['--max-cases=0'])).toThrow(/--max-cases/);
  });

  it.each(['0', '-1', 'abc', '1.5', '257'])('rejects threads %s', (value) => {
    expect(() => parseCli([`--threads=${value}`])).toThrow(/--threads/);
  });

  it('rejects an unknown flag', () => {
    expect(() => parseCli(['--nope'])).toThrow();
  });
});

describe('detectGpu', () => {
  it('is true when nvidia-smi lists a GPU', async () => {
    expect(await detectGpu(async () => 'GPU 0: NVIDIA (UUID: x)')).toBe(true);
  });
  it('is false for an empty listing', async () => {
    expect(await detectGpu(async () => '')).toBe(false);
  });
  it('is false when nvidia-smi is missing', async () => {
    expect(
      await detectGpu(async () => {
        throw new Error('ENOENT');
      }),
    ).toBe(false);
  });
});

const RUN_DIR_CPU = /synthetic-.*-cpu$/;
const RUN_DIR_GPU = /synthetic-.*-gpu$/;

describe('main', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bench-cli-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('prints usage for --help', async () => {
    const lines: string[] = [];
    expect(await main(['--help'], { log: (l) => lines.push(l) })).toEqual([]);
    expect(lines).toEqual([USAGE]);
  });

  it('names every missing or absent input', async () => {
    const gguf = join(dir, 'a.gguf');
    writeFileSync(gguf, 'x');
    await expect(
      main([`--gguf-1.7b=${gguf}`, '--gguf-4b=missing.gguf']),
    ).rejects.toThrow(
      /--llama-server-bin is required[\s\S]*--gguf-4b: no such file missing\.gguf/,
    );
  });

  it(
    'dry run writes JSON and Markdown for the CPU run and skips an absent GPU',
    async () => {
      const lines: string[] = [];
      const written = await main(['--dry-run', '--gpu', `--out=${dir}`], {
        exec: async () => '',
        log: (l) => lines.push(l),
      });
      expect(written).toHaveLength(1);
      expect(written[0]).toMatch(RUN_DIR_CPU);
      const report = JSON.parse(
        readFileSync(join(written[0], 'report.json'), 'utf8'),
      );
      expect(report.combos).toHaveLength(4);
      expect(report.requestsIdentical).toBe(true);
      expect(readFileSync(join(written[0], 'report.md'), 'utf8')).toContain(
        'No recommendation',
      );
      expect(lines.join('\n')).toContain('No GPU detected');
    },
    DRY_RUN_TIMEOUT_MS,
  );

  it(
    '--gpu-only writes just the GPU report, and nothing without a GPU',
    async () => {
      const lines: string[] = [];
      const written = await main(['--dry-run', '--gpu-only', `--out=${dir}`], {
        exec: async () => 'GPU 0: x',
        log: (l) => lines.push(l),
      });
      expect(written).toHaveLength(1);
      expect(written[0]).toMatch(RUN_DIR_GPU);
      const none = await main(['--dry-run', '--gpu-only', `--out=${dir}`], {
        exec: async () => '',
        log: (l) => lines.push(l),
      });
      expect(none).toEqual([]);
      expect(lines.join(' ')).toContain('No GPU detected');
    },
    DRY_RUN_TIMEOUT_MS,
  );

  it(
    '--gpu-device vulkan runs the GPU report without calling nvidia-smi',
    async () => {
      const probes: string[] = [];
      const written = await main(
        ['--dry-run', '--gpu-only', '--gpu-device=vulkan', `--out=${dir}`],
        {
          exec: async (command) => {
            probes.push(command);
            return '';
          },
          log: () => undefined,
        },
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatch(RUN_DIR_GPU);
      expect(probes).toEqual([]);
    },
    DRY_RUN_TIMEOUT_MS,
  );

  it(
    'dry run replays only the first --max-cases warm cases',
    async () => {
      const written = await main(
        ['--dry-run', `--max-cases=${MAX_CASES}`, `--out=${dir}`],
        { log: () => undefined },
      );
      const report = JSON.parse(
        readFileSync(join(written[0], 'report.json'), 'utf8'),
      );
      expect(report.combos[0].samples).toHaveLength(MAX_CASES);
    },
    DRY_RUN_TIMEOUT_MS,
  );

  it(
    'dry run also writes a GPU report when a GPU is detected',
    async () => {
      const written = await main(['--dry-run', '--gpu', `--out=${dir}`], {
        exec: async () => 'GPU 0: x',
        log: () => undefined,
      });
      expect(written).toHaveLength(2);
      expect(written[0]).toMatch(RUN_DIR_CPU);
      expect(written[1]).toMatch(RUN_DIR_GPU);
      expect(
        JSON.parse(readFileSync(join(written[1], 'report.json'), 'utf8'))
          .settings.gpu,
      ).toBe(true);
    },
    DRY_RUN_TIMEOUT_MS,
  );
});

describe('provenance', () => {
  const spec = (ollamaTag: string, ggufPath: string) => ({
    key: 'qwen3-1.7b' as const,
    ollamaTag,
    ggufPath,
  });

  it('hashes a file and returns null for a missing one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-hash-'));
    const file = join(dir, 'a.gguf');
    writeFileSync(file, 'abc');
    expect(await sha256File(file)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(await sha256File(join(dir, 'none'))).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads digests from /api/tags, with or without :latest', async () => {
    const server = await startFakeOllama();
    try {
      const [tagged, latest, absent] = await gatherProvenance(
        [spec('qwen3:1.7b', 'x'), spec('qwen3', 'y'), spec('nope', 'z')],
        server.origin + '/',
        async (path) => `hash-${path}`,
      );
      expect(tagged.ollamaDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(latest.ollamaDigest).toBe(tagged.ollamaDigest);
      expect(absent).toMatchObject({
        ollamaDigest: null,
        ggufSha256: 'hash-z',
      });
    } finally {
      await server.close();
    }
  });

  it('gives null digests when Ollama is unreachable', async () => {
    const [entry] = await gatherProvenance(
      [spec('a', 'p')],
      'http://127.0.0.1:1',
      async () => null,
    );
    expect(entry).toMatchObject({ ollamaDigest: null, ggufSha256: null });
  });
});
