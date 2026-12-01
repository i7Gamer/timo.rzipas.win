// A corrupt or conflicting reviewed profile refuses the run with one readable,
// structured failure (never a stack trace) before anything is restarted.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { reviewedProfileRefusal } from '../../../tests/ask/llama-server.ts';

const WEIGHTS = 'c'.repeat(64);
const OTHER_WEIGHTS = 'd'.repeat(64);
const TEMPLATE = 'e'.repeat(64);
const ALIAS = `qwen3-1.7b@sha256-${WEIGHTS}`;
const PROFILE = {
  schemaVersion: 1,
  name: 'qwen3-1.7b',
  backend: 'llama-server',
  ggufFile: 'model.gguf',
  ggufSha256: WEIGHTS,
  alias: ALIAS,
  template: 'qwen.jinja',
  templateSha256: TEMPLATE,
  contextTokens: 2048,
  parallelSlots: 1,
  gpuLayers: 99,
  priority: 'normal',
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
const profilesDir = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'profile-refusal-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(dir, name), text);
  return dir;
};
const refusal = (dir: string, weightsFlag: string | null = null) =>
  reviewedProfileRefusal({ alias: ALIAS, weightsFlag, dir });

describe('reviewedProfileRefusal', () => {
  it('has no refusal for a sound profile', () => {
    const dir = profilesDir({ 'a.json': JSON.stringify(PROFILE) });
    expect(refusal(dir)).toEqual({ profile: PROFILE, refusal: null });
  });

  it('refuses a corrupt profile file by name, once', () => {
    const result = refusal(profilesDir({ 'a.json': '{not json' }));
    expect(result.profile).toBeNull();
    expect(result.refusal).toMatch(/^the reviewed profile refuses this run: /);
    expect(result.refusal).toMatch(/a\.json/);
    expect(result.refusal!.match(/a\.json/g)).toHaveLength(1);
  });

  it('refuses an unknown alias', () => {
    const result = reviewedProfileRefusal({
      alias: `other@sha256-${WEIGHTS}`,
      weightsFlag: null,
      dir: profilesDir({ 'a.json': JSON.stringify(PROFILE) }),
    });
    expect(result.refusal).toMatch(/no reviewed profile names alias/);
  });

  it('refuses a weights flag that conflicts with the profile', () => {
    const dir = profilesDir({ 'a.json': JSON.stringify(PROFILE) });
    expect(refusal(dir, OTHER_WEIGHTS).refusal).toMatch(/conflicts/);
  });

  it('refuses an unreadable profile directory', () => {
    const dir = join(tmpdir(), 'profile-refusal-missing-dir');
    expect(refusal(dir).refusal).toMatch(/refuses this run/);
  });
});
