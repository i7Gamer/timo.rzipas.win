import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  profileByName,
  reviewedDigests,
} from '../../../tests/ask/llama-server';
import { describe, expect, it } from 'vitest';
import {
  PHASE_RECORD_VERSION,
  buildPhaseRecord,
  phaseRecordBlockers,
  phaseEvidenceBlockers,
  phaseRecordsBlockers,
  type PhaseEvidence,
  type PhaseRecord,
  type ReviewedDigests,
} from '../../../tests/ask/receipt';

const SHA = 'a'.repeat(40);
const GGUF = '3'.repeat(64);
const TEMPLATE = 'e'.repeat(64);
const PROFILE_DIGEST = 'd'.repeat(64);
const OTHER_DIGEST = 'f'.repeat(64);
const IMAGE_ID = `sha256:${'1'.repeat(64)}`;
const INSTANCE = { pid: 4242, startTime: '2026-12-01T10:00:00Z' };
const OFFLOADED_LAYERS = 99;
const SUITE_DIGEST = 'b'.repeat(64);

const reviewed: ReviewedDigests = {
  name: 'qwen3-1.7b',
  ggufSha256: GGUF,
  templateSha256: TEMPLATE,
  profileSha256: PROFILE_DIGEST,
};

function record(over: Partial<PhaseRecord> = {}): PhaseRecord {
  return {
    version: PHASE_RECORD_VERSION,
    phase: 'gate',
    collector: 'live',
    commit: { requested: SHA, site: SHA, gateway: SHA },
    images: { site: IMAGE_ID, gateway: IMAGE_ID },
    frontend: { en: 'model', de: 'model' },
    browser: 'https://ask.example.test',
    listener: INSTANCE,
    launcher: { observed: true, build: 'b4567', backend: 'gpu' },
    offload: { observedLayers: OFFLOADED_LAYERS, requestedLayers: 99 },
    profile: {
      name: 'qwen3-1.7b',
      ggufSha256: GGUF,
      templateSha256: TEMPLATE,
      profileSha256: PROFILE_DIGEST,
    },
    scope: { suite: 'release', total: 3, manifestDigest: SUITE_DIGEST },
    ...over,
  };
}

describe('phase evidence record', () => {
  it('passes a complete live record that matches the reviewed profile', () => {
    expect(phaseRecordBlockers(record(), reviewed)).toEqual([]);
  });

  it('is versioned and built from what the phase observed', () => {
    expect(
      buildPhaseRecord({
        phase: 'recovery',
        collector: 'live',
        requestedSha: SHA,
        running: {
          site: { imageId: IMAGE_ID, revision: SHA },
          gateway: { imageId: IMAGE_ID, revision: SHA },
        },
        observedSite: { en: 'model', de: 'model' },
        browser: 'https://ask.example.test',
        instance: {
          ...INSTANCE,
          ggufSha256: GGUF,
          templateSha256: TEMPLATE,
          profileSha256: PROFILE_DIGEST,
          backend: 'gpu',
          gpuLayers: OFFLOADED_LAYERS,
        },
        launcher: { observed: true, build: 'b4567' },
        profileName: 'qwen3-1.7b',
        requestedLayers: 99,
        suite: { name: 'release', total: 3, manifestDigest: SUITE_DIGEST },
      }),
    ).toEqual({ ...record({ phase: 'recovery' }) });
  });

  it('fails the wrong collector, even in recovery', () => {
    expect(
      phaseRecordBlockers(
        record({ phase: 'recovery', collector: 'fixture' }),
        reviewed,
      ),
    ).toContain('the recovery evidence did not come from the live collector');
    expect(
      phaseRecordBlockers(record({ collector: undefined }), reviewed),
    ).toContain('the gate evidence did not come from the live collector');
  });

  it('fails the wrong template in recovery', () => {
    const wrong = record({
      phase: 'recovery',
      profile: { ...record().profile, templateSha256: OTHER_DIGEST },
    });
    expect(phaseRecordBlockers(wrong, reviewed)).toContain(
      'the recovery chat template differs from the reviewed profile qwen3-1.7b',
    );
  });

  it('fails the right alias with the wrong profile digest', () => {
    const wrong = record({
      profile: { ...record().profile, profileSha256: OTHER_DIGEST },
    });
    expect(phaseRecordBlockers(wrong, reviewed)).toContain(
      'the gate profile digest differs from the reviewed profile qwen3-1.7b',
    );
  });

  it('fails the wrong weights and a different profile name', () => {
    const blockers = phaseRecordBlockers(
      record({
        profile: { ...record().profile, ggufSha256: OTHER_DIGEST, name: 'x' },
      }),
      reviewed,
    );
    expect(blockers).toContain(
      'the gate weights differ from the reviewed profile qwen3-1.7b',
    );
    expect(blockers).toContain(
      'the gate ran profile x, not the reviewed qwen3-1.7b',
    );
  });

  it('treats an unknown digest as a failure, never as success', () => {
    const blockers = phaseRecordBlockers(
      record({
        profile: {
          name: 'qwen3-1.7b',
          ggufSha256: null,
          templateSha256: null,
          profileSha256: null,
        },
      }),
      reviewed,
    );
    expect(blockers).toEqual(
      expect.arrayContaining([
        'the gate weights were not observed',
        'the gate chat template was not observed',
        'the gate profile digest was not observed',
      ]),
    );
  });

  it('requires the reviewed profile itself', () => {
    expect(phaseRecordBlockers(record(), null)).toContain(
      'no reviewed profile to compare the gate against',
    );
  });

  it('does not count requested GPU layers as observed', () => {
    const blockers = phaseRecordBlockers(
      record({ offload: { observedLayers: null, requestedLayers: 99 } }),
      reviewed,
    );
    expect(blockers).toContain(
      'the gate offloaded layers were not observed (99 were only requested)',
    );
    expect(
      phaseRecordBlockers(
        record({ offload: { observedLayers: 0, requestedLayers: 99 } }),
        reviewed,
      ),
    ).toContain('the gate observed no offloaded layers on a GPU');
  });

  it('fails an unknown launcher, build, backend, listener and mode', () => {
    const blockers = phaseRecordBlockers(
      record({
        launcher: { observed: false, build: null, backend: null },
        listener: null,
        frontend: { en: null, de: 'fallback' },
        browser: null,
      }),
      reviewed,
    );
    expect(blockers).toEqual(
      expect.arrayContaining([
        'the gate launcher evidence is missing',
        'the gate llama-server build was not observed',
        'the gate backend was not observed',
        'the gate model listener (pid, start time) was not observed',
        'the gate EN frontend mode was not observed as model',
        'the gate DE frontend mode was fallback, not model',
        'the gate browser identity was not configured',
      ]),
    );
  });

  it('fails a commit and image pair that do not match', () => {
    const blockers = phaseRecordBlockers(
      record({
        commit: { requested: SHA, site: 'b'.repeat(40), gateway: null },
        images: { site: null, gateway: IMAGE_ID },
      }),
      reviewed,
    );
    expect(blockers).toEqual(
      expect.arrayContaining([
        `the gate site image embeds revision ${'b'.repeat(40)}, not the requested ${SHA}`,
        'the gate gateway image embeds no revision',
        'the gate site image was not identified',
      ]),
    );
  });

  it('fails an unsupported record version or a missing scope', () => {
    expect(
      phaseRecordBlockers(
        { ...record(), version: 99 as typeof PHASE_RECORD_VERSION },
        reviewed,
      ),
    ).toContain('the gate evidence record has version 99, not 1');
    expect(phaseRecordBlockers(record({ scope: null }), reviewed)).toContain(
      'the gate measurement scope was not recorded',
    );
  });
});

describe('records compared across phases', () => {
  const gate = record();
  const recovery = record({ phase: 'recovery' });

  it('passes when every phase matches the profile and the same process', () => {
    expect(phaseRecordsBlockers([gate, recovery], reviewed)).toEqual([]);
  });

  it('checks each phase on its own, not just the first', () => {
    const bad = record({
      phase: 'recovery',
      profile: { ...record().profile, templateSha256: OTHER_DIGEST },
    });
    const blockers = phaseRecordsBlockers([gate, bad], reviewed);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toContain('recovery chat template');
  });

  it('also checks a later direct-route record', () => {
    const direct = record({ phase: 'direct', collector: 'fixture' });
    expect(phaseRecordsBlockers([gate, recovery, direct], reviewed)).toContain(
      'the direct evidence did not come from the live collector',
    );
  });

  it('fails a replaced model process', () => {
    const replaced = record({
      phase: 'recovery',
      listener: { pid: 9999, startTime: '2026-12-01T11:00:00Z' },
    });
    expect(phaseRecordsBlockers([gate, replaced], reviewed)).toContain(
      'the model process was replaced between gate and recovery (pid 4242 became 9999)',
    );
  });

  it('fails a replaced process with the same pid but a new start time', () => {
    const replaced = record({
      phase: 'recovery',
      listener: { pid: INSTANCE.pid, startTime: '2026-12-01T11:00:00Z' },
    });
    expect(
      phaseRecordsBlockers([gate, replaced], reviewed).join('\n'),
    ).toContain('was replaced between gate and recovery');
  });

  it('fails different commits, images and builds between phases', () => {
    const other = record({
      phase: 'recovery',
      images: { site: `sha256:${'2'.repeat(64)}`, gateway: IMAGE_ID },
      launcher: { observed: true, build: 'b9999', backend: 'gpu' },
    });
    const text = phaseRecordsBlockers([gate, other], reviewed).join('\n');
    expect(text).toContain('site image differs between gate and recovery');
    expect(text).toContain(
      'llama-server build differs between gate and recovery',
    );
  });

  it('fails a record list with no records', () => {
    expect(phaseRecordsBlockers([], reviewed)).toEqual([
      'no phase evidence record was collected',
    ]);
  });
});

describe('reviewedDigests', () => {
  it('hashes the profile file the launcher hashes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'profiles-'));
    const file = JSON.stringify({
      schemaVersion: 1,
      name: 'tiny',
      backend: 'llama-server',
      ggufFile: 'a.gguf',
      ggufSha256: GGUF,
      alias: `tiny@sha256-${GGUF}`,
      template: 't.jinja',
      templateSha256: TEMPLATE,
      contextTokens: 2048,
      parallelSlots: 1,
      gpuLayers: 99,
      priority: 'normal',
    });
    writeFileSync(join(dir, 'tiny.json'), file);
    const profile = profileByName('tiny', dir);
    expect(reviewedDigests(profile, dir)).toEqual({
      name: 'tiny',
      ggufSha256: GGUF,
      templateSha256: TEMPLATE,
      profileSha256: createHash('sha256').update(file).digest('hex'),
    });
    expect(() => reviewedDigests({ ...profile, name: 'other' }, dir)).toThrow(
      'no profile file for other',
    );
  });
});

describe('phaseEvidenceBlockers (the release join hook)', () => {
  const phase = (name: 'gate' | 'recovery', rec?: PhaseRecord) =>
    ({ phase: name, record: rec, reviewed }) as PhaseEvidence;

  it('passes two matching phases and a matching direct record', () => {
    expect(
      phaseEvidenceBlockers(
        [
          phase('gate', record()),
          phase('recovery', record({ phase: 'recovery' })),
        ],
        { record: record({ phase: 'direct' }) },
      ),
    ).toEqual([]);
  });

  it('fails a phase without a record, and no record at all', () => {
    expect(
      phaseEvidenceBlockers([phase('gate', record()), phase('recovery')]),
    ).toContain('the recovery phase left no evidence record');
    expect(phaseEvidenceBlockers([phase('gate')])).toContain(
      'no phase evidence record was collected',
    );
  });

  it('judges recovery against its own reviewed digests, not the gate’s', () => {
    const blockers = phaseEvidenceBlockers([
      phase('gate', record()),
      {
        ...phase('recovery', record({ phase: 'recovery' })),
        reviewed: { ...reviewed, templateSha256: OTHER_DIGEST },
      },
    ]);
    expect(blockers).toContain(
      'the recovery chat template differs from the reviewed profile qwen3-1.7b',
    );
  });

  it('fails a replaced process across the phases', () => {
    const replaced = record({
      phase: 'recovery',
      listener: { pid: 9999, startTime: '2026-12-01T11:00:00Z' },
    });
    expect(
      phaseEvidenceBlockers([
        phase('gate', record()),
        phase('recovery', replaced),
      ]),
    ).toContain(
      'the model process was replaced between gate and recovery (pid 4242 became 9999)',
    );
  });

  it('fails a direct record from the wrong collector', () => {
    expect(
      phaseEvidenceBlockers([phase('gate', record())], {
        record: record({ phase: 'direct', collector: 'fixture' }),
      }),
    ).toContain('the direct evidence did not come from the live collector');
  });
});
