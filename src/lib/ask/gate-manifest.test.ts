// Lane 1 P2: the required fixture manifest is chosen once, before the phases
// run: the gate's built-in cases plus any reviewed extras. These cases run the
// evaluator itself (--manifest-only prints the manifest and stops, nothing is
// contacted) so the CLI wiring is covered, not only the helper.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { joinPhases } from '../../../tests/ask/release-run.ts';
import type { PhaseEvidence } from '../../../tests/ask/receipt.ts';
import { INSTANCE, RELEASE_EXTRAS } from './release-evidence.ts';

const EVALUATOR = 'tests/ask/evaluate.ts';
const TRANSPORT = 'http://127.0.0.1:18093';
const PROJECT = 'ask-manifest-check';
const SUITE = 'reviewed-extras';
const EXTRA_QUESTION = 'Which hobby does Timo not talk about?';
// The key carries the stable id and a fingerprint of the input.
const EXTRA_PREFIX = `${SUITE}:extra-1#`;
const isExtra = (key: string) => key.startsWith(EXTRA_PREFIX);
const CLI_TIMEOUT_MS = 60_000;
const SHA = 'a'.repeat(40);
const IMAGE = { imageId: `sha256:${'1'.repeat(64)}`, revision: SHA };
const WEIGHTS = 'c'.repeat(64);
const EXITED = { gate: { exitCode: 0 }, recovery: { exitCode: 0 } };

let directory = '';
let extras = '';
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'ask-manifest-'));
  extras = join(directory, `${SUITE}.json`);
  writeFileSync(
    extras,
    JSON.stringify([
      {
        id: 'extra-1',
        locale: 'en',
        question: EXTRA_QUESTION,
        status: 'unknown',
        acceptableIds: [[]],
      },
    ]),
  );
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function manifest(...flags: string[]): string[] {
  const output = execFileSync(
    process.execPath,
    [EVALUATOR, '--http', TRANSPORT, ...flags, '--manifest-only'],
    { encoding: 'utf8', timeout: CLI_TIMEOUT_MS },
  );
  return (
    JSON.parse(output.trim().split('\n').at(-1)!) as { required: string[] }
  ).required;
}

describe('the required fixture manifest (evaluator CLI)', () => {
  it('is the built-in gate cases, without duplicates', () => {
    const required = manifest('--gate');
    expect(required.length).toBeGreaterThan(0);
    expect(new Set(required).size).toBe(required.length);
    expect(required.some(isExtra)).toBe(false);
  });

  it('appends a distinct extra as one more required row', () => {
    const base = manifest('--gate');
    const withExtra = manifest('--gate', '--questions', extras);
    expect(withExtra).toHaveLength(base.length + 1);
    expect(withExtra.slice(0, base.length)).toEqual(base);
    expect(withExtra.at(-1)?.startsWith(EXTRA_PREFIX)).toBe(true);
  });

  it('is the same for the recovery phase, so the join accepts them together', () => {
    const gate = manifest('--gate', '--questions', extras);
    const recovery = manifest(
      '--recovery',
      '--reset-compose-project',
      PROJECT,
      '--questions',
      extras,
    );
    expect(new Set(recovery)).toEqual(new Set(gate));
  });
});

describe('an extra that is required but not covered', () => {
  const evidence = (
    required: string[],
    attempted: string[],
  ): PhaseEvidence => ({
    phase: 'gate',
    attemptId: 'attempt-test',
    ...RELEASE_EXTRAS,
    deadline: { selectorMs: 6_000 },
    requestedSha: SHA,
    checkout: { commit: SHA, status: 'clean' },
    running: { site: IMAGE, gateway: IMAGE },
    target: {
      host: '192.0.2.55:8091',
      runtime: 'llama-server',
      profile: {
        requested: { contextTokens: 2048 },
        observed: { contextTokens: 2048 },
      },
      launcherEvidence: true,
    },
    weights: {
      expectedSha256: WEIGHTS,
      observedSha256: WEIGHTS,
      manifestDigest: null,
    },
    backend: {
      claimed: 'cpu',
      observed: 'cpu',
      gpuLayers: null,
      instance: INSTANCE,
    },
    fixtures: { required, attempted, completed: attempted, matched: attempted },
    timings: { warmP95Ms: 1, coldMs: 1 },
    recovery: { recovered: true },
    gatePassed: true,
  });

  it('counts as required and blocks the release when it did not run', () => {
    const required = manifest('--gate', '--questions', extras);
    const builtIns = required.filter((key) => !isExtra(key));
    const gate = evidence(required, builtIns);
    const recovery = { ...gate, phase: 'recovery' as const };
    const receipt = joinPhases(gate, recovery, {}, EXITED);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      `1 of ${required.length} required fixtures did not run`,
    );
  });

  it('releases when every required row, extra included, ran', () => {
    const required = manifest('--gate', '--questions', extras);
    const gate = evidence(required, required);
    const receipt = joinPhases(
      gate,
      { ...gate, phase: 'recovery' },
      {},
      EXITED,
    );
    expect(receipt.blockers).toEqual([]);
  });
});
