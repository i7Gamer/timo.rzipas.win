// Contract 4 / O1, O2, O4: a measured fact is not a releasable result. Every
// refusal below must give diagnostics only, never a release pass.
import { describe, expect, it } from 'vitest';
import {
  buildReceipt,
  checkoutStatus,
  fixtureKey,
  ollamaBackend,
  ollamaWeightBlob,
  runningImage,
  withExtras,
  RECEIPT_VERSION,
  type ReceiptInput,
} from '../../../tests/ask/receipt.ts';
import { parseInstance } from '../../../tests/ask/llama-server.ts';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const IMAGE_ID = `sha256:${'1'.repeat(64)}`;
const WEIGHTS = 'c'.repeat(64);
const MANIFEST = 'd'.repeat(64);
const REQUIRED = ['routing:q1', 'routing:q2', 'held-out:q3'];

const good = (): ReceiptInput => ({
  requestedSha: SHA,
  checkout: { commit: SHA, status: 'clean' },
  running: {
    site: { imageId: IMAGE_ID, revision: SHA },
    gateway: { imageId: IMAGE_ID, revision: SHA },
  },
  target: {
    host: '192.0.2.55:8091',
    runtime: 'llama-server',
    profile: { contextTokens: 2048, parallelSlots: 1 },
  },
  weights: {
    expectedSha256: WEIGHTS,
    observedSha256: WEIGHTS,
    manifestDigest: null,
  },
  backend: { claimed: 'cpu', observed: 'cpu', gpuLayers: null },
  fixtures: {
    required: REQUIRED,
    attempted: [...REQUIRED],
    completed: [...REQUIRED],
  },
  timings: { warmP95Ms: 2_000, coldMs: 3_000 },
  recovery: { recovered: true },
  gatePassed: true,
});

const blockers = (over: Partial<ReceiptInput>) =>
  buildReceipt({ ...good(), ...over }).blockers;

describe('buildReceipt', () => {
  it('releases a genuine, fully identified full run', () => {
    const receipt = buildReceipt(good());
    expect(receipt.version).toBe(RECEIPT_VERSION);
    expect(receipt.blockers).toEqual([]);
    expect(receipt.releasable).toBe(true);
    expect(receipt.requestedSha).toBe(SHA);
  });

  describe.each([
    ['no candidate SHA requested', { requestedSha: null }, /no candidate SHA/],
    [
      'checkout is another commit',
      { checkout: { commit: OTHER_SHA, status: 'clean' as const } },
      /checkout/,
    ],
    [
      'checkout status unknown',
      { checkout: { commit: SHA, status: 'unknown' as const } },
      /status is unknown/,
    ],
    [
      'checkout dirty',
      { checkout: { commit: SHA, status: 'dirty' as const } },
      /uncommitted/,
    ],
    [
      'site image not identified',
      { running: { site: null, gateway: good().running.gateway } },
      /site image/,
    ],
    [
      'gateway image has no embedded revision',
      {
        running: {
          site: good().running.site,
          gateway: { imageId: IMAGE_ID, revision: null },
        },
      },
      /gateway image .*no embedded revision/,
    ],
    [
      'stale site image',
      {
        running: {
          site: { imageId: IMAGE_ID, revision: OTHER_SHA },
          gateway: good().running.gateway,
        },
      },
      /site image .*revision/,
    ],
    [
      'stale gateway image',
      {
        running: {
          site: good().running.site,
          gateway: { imageId: IMAGE_ID, revision: OTHER_SHA },
        },
      },
      /gateway image .*revision/,
    ],
    [
      'no target host',
      { target: { ...good().target, host: null } },
      /target host/,
    ],
    [
      'no profile',
      { target: { ...good().target, profile: null } },
      /effective profile/,
    ],
    [
      'weights never observed',
      { weights: { ...good().weights, observedSha256: null } },
      /weights .*not verified/,
    ],
    [
      'no reviewed weight digest',
      { weights: { ...good().weights, expectedSha256: null } },
      /weights .*not verified/,
    ],
    [
      'wrong but present weights',
      { weights: { ...good().weights, observedSha256: 'e'.repeat(64) } },
      /weights .*differ/,
    ],
    [
      'a manifest digest passed as the weight hash',
      {
        weights: {
          expectedSha256: WEIGHTS,
          observedSha256: MANIFEST,
          manifestDigest: MANIFEST,
        },
      },
      /manifest digest is not the weight blob/,
    ],
    [
      'backend not observed',
      { backend: { claimed: 'cpu' as const, observed: null, gpuLayers: null } },
      /backend was not observed/,
    ],
    [
      'GPU requested but CPU observed',
      {
        backend: {
          claimed: 'gpu' as const,
          observed: 'cpu' as const,
          gpuLayers: 0,
        },
      },
      /claimed gpu .*observed cpu/,
    ],
    [
      'GPU claimed without layers',
      {
        backend: {
          claimed: 'gpu' as const,
          observed: 'gpu' as const,
          gpuLayers: null,
        },
      },
      /layers/,
    ],
    [
      'GPU claimed with zero layers',
      {
        backend: {
          claimed: 'gpu' as const,
          observed: 'gpu' as const,
          gpuLayers: 0,
        },
      },
      /layers/,
    ],
    [
      'a subset run',
      {
        fixtures: {
          required: REQUIRED,
          attempted: [REQUIRED[0]],
          completed: [REQUIRED[0]],
        },
      },
      /2 of 3 required fixtures did not run/,
    ],
    [
      'zero completions',
      {
        fixtures: {
          required: REQUIRED,
          attempted: [...REQUIRED],
          completed: [],
        },
      },
      /no fixture completed/,
    ],
    ['no recovery evidence', { recovery: { recovered: null } }, /recovery/],
    ['recovery failed', { recovery: { recovered: false } }, /recovery/],
    [
      'no cold timing',
      { timings: { warmP95Ms: 2_000, coldMs: null } },
      /timings/,
    ],
    [
      'no warm timing',
      { timings: { warmP95Ms: null, coldMs: 3_000 } },
      /timings/,
    ],
    ['gate not passed', { gatePassed: false }, /gate/],
    ['gate not evaluated', { gatePassed: null }, /gate/],
  ])('refuses: %s', (_name, over, message) => {
    it('gives diagnostics only, never a release', () => {
      const receipt = buildReceipt({ ...good(), ...over });
      expect(receipt.releasable).toBe(false);
      expect(receipt.blockers.join('\n')).toMatch(message);
    });
  });

  it('keeps every blocker, not only the first', () => {
    expect(
      blockers({
        requestedSha: null,
        gatePassed: false,
        recovery: { recovered: false },
      }).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('accepts a GPU run only with observed GPU and layers', () => {
    const receipt = buildReceipt({
      ...good(),
      backend: { claimed: 'gpu', observed: 'gpu', gpuLayers: 29 },
    });
    expect(receipt.releasable).toBe(true);
  });
});

describe('mandatory fixtures (O4)', () => {
  const required = [
    { suite: 'routing', question: 'q1' },
    { suite: 'routing', question: 'q2' },
  ];

  it('keys a fixture by suite and question', () => {
    expect(fixtureKey(required[0])).toBe('routing:q1');
  });

  it('appends extras and never replaces the mandatory set', () => {
    const extras = [{ suite: 'custom', question: 'mine' }];
    expect(withExtras(required, extras).map(fixtureKey)).toEqual([
      'routing:q1',
      'routing:q2',
      'custom:mine',
    ]);
  });

  it('does not duplicate an extra that is already mandatory', () => {
    expect(withExtras(required, [required[1]])).toHaveLength(2);
  });

  it('a full run with extras still covers every mandatory ID', () => {
    const run = withExtras(required, [{ suite: 'custom', question: 'mine' }]);
    const keys = run.map(fixtureKey);
    const receipt = buildReceipt({
      ...good(),
      fixtures: {
        required: required.map(fixtureKey),
        attempted: keys,
        completed: keys,
      },
    });
    expect(receipt.releasable).toBe(true);
  });

  it('a run of only the extras is a subset', () => {
    const keys = ['custom:mine'];
    const receipt = buildReceipt({
      ...good(),
      fixtures: {
        required: required.map(fixtureKey),
        attempted: keys,
        completed: keys,
      },
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join()).toMatch(
      /2 of 2 required fixtures did not run/,
    );
  });
});

describe('checkoutStatus', () => {
  it('is clean only with an empty, successful porcelain reading', () => {
    expect(checkoutStatus({ ok: true, stdout: '' })).toBe('clean');
  });
  it('is dirty with output', () => {
    expect(checkoutStatus({ ok: true, stdout: ' M a.ts\n' })).toBe('dirty');
  });
  it('is unknown when git failed, whatever it printed', () => {
    expect(checkoutStatus({ ok: false, stdout: '' })).toBe('unknown');
  });
});

describe('runningImage', () => {
  const REVISION_LABEL = 'org.opencontainers.image.revision';
  it('reads the image id and embedded revision of a running container', () => {
    expect(
      runningImage([
        { Image: IMAGE_ID, Config: { Labels: { [REVISION_LABEL]: SHA } } },
      ]),
    ).toEqual({ imageId: IMAGE_ID, revision: SHA });
  });
  it('has a null revision without the label', () => {
    expect(runningImage([{ Image: IMAGE_ID, Config: { Labels: {} } }])).toEqual(
      { imageId: IMAGE_ID, revision: null },
    );
    expect(runningImage([{ Image: IMAGE_ID }])).toEqual({
      imageId: IMAGE_ID,
      revision: null,
    });
  });
  it.each([[null], [[]], [[{}]], [[{ Image: 5 }]], ['x']])(
    'is null for %j',
    (body) => {
      expect(runningImage(body)).toBeNull();
    },
  );
});

describe('ollama evidence', () => {
  const MODEL = 'qwen3:1.7b';
  it('reads the weight blob from the modelfile, not the manifest digest', () => {
    expect(
      ollamaWeightBlob({
        modelfile: `FROM /root/.ollama/models/blobs/sha256-${WEIGHTS}\nTEMPLATE x`,
      }),
    ).toBe(WEIGHTS);
  });
  it.each([[null], [{}], [{ modelfile: 'FROM qwen3' }], [{ modelfile: 5 }]])(
    'has no blob for %j',
    (body) => {
      expect(ollamaWeightBlob(body)).toBeNull();
    },
  );
  it('reads CPU and GPU from the resident size', () => {
    const body = (vram: number) => ({
      models: [{ name: MODEL, size: 100, size_vram: vram }],
    });
    expect(ollamaBackend(body(0), MODEL)).toBe('cpu');
    expect(ollamaBackend(body(50), MODEL)).toBe('gpu');
  });
  it.each([
    [null],
    [{}],
    [{ models: [] }],
    [{ models: [{ name: 'other', size_vram: 1 }] }],
    [{ models: [{ name: MODEL }] }],
  ])('does not observe a backend from %j', (body) => {
    expect(ollamaBackend(body, MODEL)).toBeNull();
  });
});

describe('probe evidence (llama-server)', () => {
  it('carries the GGUF SHA, backend and layers the launcher reports', () => {
    expect(
      parseInstance(
        JSON.stringify({
          pid: 4,
          startTime: 't',
          ggufSha256: WEIGHTS,
          backend: 'gpu',
          gpuLayers: 29,
        }),
      ),
    ).toEqual({
      pid: 4,
      startTime: 't',
      ggufSha256: WEIGHTS,
      backend: 'gpu',
      gpuLayers: 29,
    });
  });
  it('drops malformed optional evidence instead of trusting it', () => {
    expect(
      parseInstance(
        JSON.stringify({
          pid: 4,
          startTime: 't',
          ggufSha256: 'short',
          backend: 'tpu',
          gpuLayers: -1,
        }),
      ),
    ).toEqual({ pid: 4, startTime: 't' });
  });
});
