// R3-R6 of the 0db54e7 review: the reviewed profile is the expected identity,
// observations say where they came from, an unreadable deadline is an error,
// and the final question set is identified by its keys, not its size.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildReceipt,
  describeSuite,
  directRouteEvidence,
  FINAL_SET_SIZE,
  observedSiteModes,
  phaseDriftBlockers,
} from '../../../tests/ask/receipt.ts';
import { selectorDeadlineFromEnv } from '../../../tests/ask/gate.ts';
import {
  instanceIdentityFailures,
  loadReviewedProfile,
  parseInstance,
  reviewedIdentityFailures,
  type LlamaProfile,
} from '../../../tests/ask/llama-server.ts';
import { collectorFor } from '../../../tests/ask/release-route.ts';
import { evidence, WEIGHTS } from './release-evidence.ts';

const TEMPLATE = 'e'.repeat(64);
const OTHER = 'f'.repeat(64);
const ALIAS = `qwen3-1.7b@sha256-${WEIGHTS}`;
const PROFILE: LlamaProfile = {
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
const PID = 4242;
const START = '2026-12-01T10:00:00Z';
const WRONG_DEADLINE_MS = 8_000;

const green = (over: Parameters<typeof evidence>[1] = {}) =>
  evidence('gate', { recovery: { recovered: true }, ...over });
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
const profilesDir = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'profiles-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(dir, name), text);
  return dir;
};

describe('R3: the reviewed profile is the expected identity', () => {
  it('loads the reviewed profile for the alias', () => {
    const dir = profilesDir({ 'a.json': JSON.stringify(PROFILE) });
    expect(loadReviewedProfile(ALIAS, dir)).toEqual({
      profile: PROFILE,
      failure: null,
    });
  });

  it('fails for a corrupted profile file instead of throwing', () => {
    const dir = profilesDir({ 'a.json': '{not json' });
    const { profile, failure } = loadReviewedProfile(ALIAS, dir);
    expect(profile).toBeNull();
    expect(failure).toMatch(/a\.json/);
  });

  it('fails for a profile with a missing field', () => {
    const { templateSha256, ...broken } = PROFILE;
    expect(templateSha256).toBe(TEMPLATE);
    const dir = profilesDir({ 'a.json': JSON.stringify(broken) });
    expect(loadReviewedProfile(ALIAS, dir).failure).toMatch(/templateSha256/);
  });

  it('fails when no reviewed profile names the alias', () => {
    const dir = profilesDir({ 'a.json': JSON.stringify(PROFILE) });
    expect(loadReviewedProfile('other@sha256-' + WEIGHTS, dir).failure).toMatch(
      /no reviewed profile/,
    );
  });

  it('accepts a command line that agrees with the profile', () => {
    expect(
      reviewedIdentityFailures({
        alias: ALIAS,
        profile: PROFILE,
        weightsFlag: WEIGHTS,
      }),
    ).toEqual([]);
    expect(
      reviewedIdentityFailures({
        alias: ALIAS,
        profile: PROFILE,
        weightsFlag: null,
      }),
    ).toEqual([]);
  });

  it('rejects a weights flag that conflicts with the profile before any restart', () => {
    const failures = reviewedIdentityFailures({
      alias: ALIAS,
      profile: PROFILE,
      weightsFlag: OTHER,
    });
    expect(failures.join(' ')).toMatch(/--weights-sha256.*reviewed profile/);
  });

  it('rejects the wrong weights behind the right alias', () => {
    const profile = { ...PROFILE, ggufSha256: OTHER };
    const failures = reviewedIdentityFailures({
      alias: ALIAS,
      profile,
      weightsFlag: null,
    });
    expect(failures.join(' ')).toMatch(/alias digest.*reviewed profile/);
  });

  it('rejects a missing profile', () => {
    expect(
      reviewedIdentityFailures({
        alias: ALIAS,
        profile: null,
        weightsFlag: WEIGHTS,
      }).join(' '),
    ).toMatch(/no reviewed profile/);
  });

  it('keeps the profile and template digests of the probe', () => {
    const instance = parseInstance(
      JSON.stringify({
        pid: PID,
        startTime: START,
        ggufSha256: WEIGHTS,
        templateSha256: TEMPLATE,
        profileSha256: OTHER,
      }),
    );
    expect(instance).toMatchObject({
      templateSha256: TEMPLATE,
      profileSha256: OTHER,
    });
  });

  it('drops a malformed template digest', () => {
    const instance = parseInstance(
      JSON.stringify({ pid: PID, startTime: START, templateSha256: 'xyz' }),
    );
    expect(instance).not.toHaveProperty('templateSha256');
  });

  describe('instanceIdentityFailures', () => {
    const live = {
      pid: PID,
      startTime: START,
      ggufSha256: WEIGHTS,
      templateSha256: TEMPLATE,
    };
    it('passes when the instance reports the reviewed digests', () => {
      expect(instanceIdentityFailures(PROFILE, live)).toEqual([]);
    });
    it('fails on other weights', () => {
      expect(
        instanceIdentityFailures(PROFILE, { ...live, ggufSha256: OTHER }),
      ).toEqual([expect.stringMatching(/weights/)]);
    });
    it('fails on another template', () => {
      expect(
        instanceIdentityFailures(PROFILE, { ...live, templateSha256: OTHER }),
      ).toEqual([expect.stringMatching(/template/)]);
    });
    it('fails on unreported digests and on no instance', () => {
      expect(
        instanceIdentityFailures(PROFILE, { pid: PID, startTime: START }),
      ).toHaveLength(2);
      expect(instanceIdentityFailures(PROFILE, null)).toHaveLength(1);
    });
    it('fails without a reviewed profile', () => {
      expect(instanceIdentityFailures(null, live)).toHaveLength(1);
    });
  });

  describe('receipt', () => {
    const blockers = (over: Parameters<typeof evidence>[1]) =>
      buildReceipt(green(over)).blockers.join('\n');
    it('releases when weights and template match the reviewed profile', () => {
      expect(buildReceipt(green()).blockers).toEqual([]);
    });
    it('blocks a missing reviewed template digest', () => {
      expect(blockers({ template: { expectedSha256: null } })).toMatch(
        /template.*not verified/,
      );
    });
    it('blocks an observed template that differs', () => {
      expect(blockers({ template: { observedSha256: OTHER } })).toMatch(
        /template.*differs/,
      );
    });
    it('blocks an unobserved template', () => {
      expect(blockers({ template: { observedSha256: null } })).toMatch(
        /template.*not verified/,
      );
    });
    it('blocks wrong weights with the right alias', () => {
      expect(blockers({ weights: { observedSha256: OTHER } })).toMatch(
        /weights differ/,
      );
    });
  });
});

describe('R4: where an observation came from', () => {
  const blockers = (over: Parameters<typeof evidence>[1]) =>
    buildReceipt(green(over)).blockers.join('\n');

  it('blocks evidence from a test adapter', () => {
    expect(blockers({ collector: 'fixture' as never })).toMatch(
      /test adapter|fixture/,
    );
  });
  it('blocks evidence that names no collector', () => {
    const input = evidence('gate') as Partial<ReturnType<typeof evidence>>;
    delete input.collector;
    expect(buildReceipt(input as never).blockers.join('\n')).toMatch(
      /collector/,
    );
  });
  it('blocks a diagnostic Docker cleanup adapter', () => {
    const receipt = buildReceipt({
      ...evidence('gate'),
      cleanup: { adapter: 'diagnostic', restored: [], failures: [] },
    } as never);
    expect(receipt.blockers.join('\n')).toMatch(/diagnostic/);
  });
  it('records the evaluator transport apart from the observed site mode', () => {
    const receipt = buildReceipt(evidence('gate'));
    expect(receipt.evaluatorTransport).toBe('http');
    expect(receipt.observedSite).toEqual({ en: 'model', de: 'model' });
    expect(receipt.routes).toBe('http-local');
    expect(receipt).not.toHaveProperty('askMode');
    expect(receipt).not.toHaveProperty('finalRoute');
  });
  it.each(['en', 'de'] as const)(
    'blocks an unobserved %s site mode',
    (locale) => {
      expect(blockers({ observedSite: { [locale]: null } as never })).toMatch(
        new RegExp(`${locale}.*site mode`),
      );
    },
  );
  it('is production only with a direct route that used the model', () => {
    const receipt = buildReceipt(green());
    expect(receipt.stagingOnly).toBe(false);
    expect(receipt.releasable).toBe(true);
  });
  it('says staging only when the direct route is missing', () => {
    const input = evidence('gate') as Partial<ReturnType<typeof evidence>>;
    delete input.directRoute;
    const receipt = buildReceipt(input as never);
    expect(receipt.stagingOnly).toBe(true);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/staging only.*direct/);
  });
  it('says staging only when the direct route is another host', () => {
    const receipt = buildReceipt(
      evidence('gate', { directRoute: { host: '192.0.2.99:8091' } }),
    );
    expect(receipt.stagingOnly).toBe(true);
    expect(receipt.blockers.join('\n')).toMatch(/staging only.*host/);
  });
  it.each([0, null])(
    'says staging only when the direct request made %s model calls',
    (modelCalls) => {
      const receipt = buildReceipt(
        evidence('gate', { directRoute: { modelCalls } }),
      );
      expect(receipt.stagingOnly).toBe(true);
      expect(receipt.blockers.join('\n')).toMatch(/staging only.*model/);
    },
  );
});

describe('R5: an unreadable deadline is an error, never the default', () => {
  it('reads an explicit value', () => {
    expect(selectorDeadlineFromEnv('ASK_SELECTOR_TIMEOUT_MS=8000\n')).toBe(
      WRONG_DEADLINE_MS,
    );
  });
  it('treats an unset variable in a readable environment as the default', () => {
    expect(selectorDeadlineFromEnv('PATH=/bin\n')).toBe(6_000);
  });
  it.each(['', '  \n'])(
    'treats an empty environment read (%j) as unreadable',
    (text) => {
      expect(selectorDeadlineFromEnv(text)).toBeNull();
    },
  );
  it('treats a failed read as unreadable', () => {
    expect(selectorDeadlineFromEnv(null)).toBeNull();
  });
  it('blocks the receipt for an unreadable deadline', () => {
    expect(
      buildReceipt(
        evidence('gate', { deadline: { selectorMs: null } }),
      ).blockers.join('\n'),
    ).toMatch(/deadline was not attested/);
  });
  describe('phaseDriftBlockers', () => {
    const gate = evidence('gate');
    const recovery = evidence('recovery');
    it('passes equal deadlines', () => {
      expect(phaseDriftBlockers(gate, recovery)).toEqual([]);
    });
    it('fails a 6 s gate joined with an 8 s recovery', () => {
      expect(
        phaseDriftBlockers(
          gate,
          evidence('recovery', { deadline: { selectorMs: WRONG_DEADLINE_MS } }),
        ).join(' '),
      ).toMatch(/6000.*8000/);
    });
    it('fails when either phase did not attest one', () => {
      expect(
        phaseDriftBlockers(
          gate,
          evidence('recovery', { deadline: { selectorMs: null } }),
        ),
      ).toHaveLength(1);
      expect(
        phaseDriftBlockers(
          evidence('gate', { deadline: { selectorMs: null } }),
          recovery,
        ),
      ).toHaveLength(1);
    });
  });
});

describe('R6: the final set is identified by its keys', () => {
  const keys = (suite: string, count: number, tag = 'ff') =>
    Array.from({ length: count }, (_, index) => `${suite}:q${index}#${tag}`);
  const mandatory = keys('packaged-warm', 5);
  const finalKeys = keys('final-questions', FINAL_SET_SIZE);

  it('credits the final set when every one of its keys is required', () => {
    const suite = describeSuite([...mandatory, ...finalKeys], finalKeys);
    expect(suite.notCovered.join(' ')).not.toMatch(/240/);
  });
  it('keeps the warning for a substitute 240-row set', () => {
    const substitute = keys('final-questions', FINAL_SET_SIZE, 'aa');
    const suite = describeSuite([...mandatory, ...substitute], finalKeys);
    expect(suite.total).toBe(mandatory.length + FINAL_SET_SIZE);
    expect(suite.notCovered.join(' ')).toMatch(/240-question final set/);
  });
  it('keeps the warning when one key is replaced', () => {
    const swapped = [...finalKeys.slice(1), 'final-questions:other#00'];
    const suite = describeSuite([...mandatory, ...swapped], finalKeys);
    expect(suite.notCovered.join(' ')).toMatch(/240-question final set/);
  });
  it('keeps the warning when no final set is known', () => {
    const suite = describeSuite([...mandatory, ...finalKeys]);
    expect(suite.notCovered.join(' ')).toMatch(/240-question final set/);
  });
  it('keeps the warning when the known final set is not 240 questions', () => {
    const small = finalKeys.slice(0, 10);
    const suite = describeSuite([...mandatory, ...small], small);
    expect(suite.notCovered.join(' ')).toMatch(/240-question final set/);
  });
});

describe('collector, site mode and direct route from the evaluator', () => {
  it('names the Docker seam a fixture and the real command live', () => {
    expect(collectorFor({})).toBe('live');
    expect(collectorFor({ ASK_EVAL_DOCKER_SCRIPT: 'fake.mjs' })).toBe(
      'fixture',
    );
  });

  const row = (
    locale: string,
    resultMode: string | null,
    httpStatus: number | null = 200,
    modelCalls: number | null = 1,
  ) => ({ locale, resultMode, httpStatus, modelCalls });

  it('reads the site mode per locale from answered rows', () => {
    expect(
      observedSiteModes([
        row('en', 'local'),
        row('de', 'local'),
        row('en', 'packaged'),
      ]),
    ).toEqual({ en: 'local,packaged', de: 'local' });
  });
  it('leaves a locale unobserved when nothing answered in it', () => {
    expect(
      observedSiteModes([row('en', 'local'), row('de', 'local', 503)]),
    ).toEqual({ en: 'local', de: null });
    expect(observedSiteModes([row('de', null)])).toEqual({
      en: null,
      de: null,
    });
  });

  it('proves a direct route only when no proxy stood in the way', () => {
    const rows = [row('en', 'local', 200, 2), row('de', 'local', 200, 1)];
    expect(directRouteEvidence({ proxied: true, host: 'h', rows })).toBeNull();
    expect(directRouteEvidence({ proxied: false, host: 'h', rows })).toEqual({
      host: 'h',
      modelCalls: 3,
    });
  });
  it('counts only answered rows, and null calls as none', () => {
    expect(
      directRouteEvidence({
        proxied: false,
        host: 'h',
        rows: [row('en', 'local', 503, 5), row('en', 'local', 200, null)],
      }),
    ).toEqual({ host: 'h', modelCalls: 0 });
  });
});
