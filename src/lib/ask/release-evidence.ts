// Shared, fully green phase evidence for the release tests: every test starts
// from a receipt that would release and changes one thing.
import type {
  PhaseEvidence,
  PhaseName,
  RunningImage,
} from '../../../tests/ask/receipt.ts';

export const SHA = 'a'.repeat(40);
export const ATTEMPT = 'attempt-20261201T100000Z-0123abcd';
export const OTHER_ATTEMPT = 'attempt-20261201T090000Z-feedbeef';
export const IMAGE_ID = `sha256:${'1'.repeat(64)}`;
export const WEIGHTS = 'c'.repeat(64);
export const REQUIRED = ['gate:q1#aa', 'gate:q2#bb', 'held-out:q3#cc'];
export const GPU_LAYERS = 29;
export const SELECTOR_DEADLINE_MS = 6_000;
export const WARM_P95_MS = 1_500;
export const COLD_MS = 3_000;
export const INSTANCE = { pid: 4242, startTime: '2026-12-01T10:00:00Z' };
export const OTHER_INSTANCE = { pid: 4343, startTime: '2026-12-01T10:05:00Z' };
const PROFILE = { contextTokens: 4096, parallelSlots: 1 };

export const image = (revision: string | null = SHA): RunningImage => ({
  imageId: IMAGE_ID,
  revision,
});

type Overrides = {
  [Key in keyof PhaseEvidence]?: Partial<PhaseEvidence[Key]>;
} & { attemptId?: string };

/** A green gate or recovery phase on a GPU llama-server; `over` edits sections. */
export function evidence(
  phase: PhaseName,
  over: Overrides = {},
): PhaseEvidence {
  const gate = phase === 'gate';
  const base: PhaseEvidence = {
    phase,
    attemptId: ATTEMPT,
    requestedSha: SHA,
    checkout: { commit: SHA, status: 'clean' },
    running: { site: image(), gateway: image() },
    target: {
      host: '192.0.2.55:8091',
      runtime: 'llama-server',
      profile: { requested: PROFILE, observed: { ...PROFILE } },
      launcherEvidence: gate ? true : null,
    },
    weights: {
      expectedSha256: WEIGHTS,
      observedSha256: WEIGHTS,
      manifestDigest: null,
    },
    backend: {
      claimed: 'gpu',
      observed: 'gpu',
      gpuLayers: GPU_LAYERS,
      instance: INSTANCE,
    },
    fixtures: {
      required: REQUIRED,
      attempted: gate ? [...REQUIRED] : [],
      completed: gate ? [...REQUIRED] : [],
      matched: gate ? [...REQUIRED] : [],
    },
    deadline: { selectorMs: SELECTOR_DEADLINE_MS },
    timings: { warmP95Ms: gate ? WARM_P95_MS : null, coldMs: COLD_MS },
    recovery: { recovered: gate ? null : true },
    gatePassed: gate ? true : null,
  };
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(over)) {
    const current = merged[key];
    merged[key] =
      value && typeof value === 'object' && !Array.isArray(value) && current
        ? { ...(current as object), ...value }
        : value;
  }
  return merged as unknown as PhaseEvidence;
}
