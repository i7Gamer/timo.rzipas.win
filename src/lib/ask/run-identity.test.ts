import { describe, expect, it } from 'vitest';
import {
  healthMismatches,
  releaseRunProblems,
  runIdentity,
} from '../../../tests/ask/run-identity';

const SHA = 'b4e1db7a1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f';
const OTHER_SHA = '0123456789abcdef0123456789abcdef01234567';
const ALIAS = 'qwen3:1.7b';
const RELEASE_MS = 6000;
const EXPERIMENT_MS = 8000;

const identity = {
  commit: SHA,
  modelAlias: ALIAS,
  selectorTimeoutMs: RELEASE_MS,
};

describe('runIdentity', () => {
  it('takes the build SHA from ASK_GIT_SHA first', () => {
    expect(
      runIdentity({
        env: { ASK_GIT_SHA: SHA },
        gitHead: () => OTHER_SHA,
        modelAlias: ALIAS,
        selectorTimeoutMs: RELEASE_MS,
      }),
    ).toEqual(identity);
  });

  it('falls back to the checkout head, then to unknown', () => {
    const base = { env: {}, modelAlias: ALIAS, selectorTimeoutMs: RELEASE_MS };
    expect(runIdentity({ ...base, gitHead: () => SHA }).commit).toBe(SHA);
    expect(runIdentity({ ...base, gitHead: () => undefined }).commit).toBe(
      'unknown',
    );
    expect(runIdentity({ ...base, gitHead: () => 'not-a-sha' }).commit).toBe(
      'unknown',
    );
  });
});

describe('releaseRunProblems', () => {
  it('accepts the release deadline with a known commit', () => {
    expect(releaseRunProblems(identity)).toEqual([]);
  });

  it('refuses the experimental deadline', () => {
    expect(
      releaseRunProblems({ ...identity, selectorTimeoutMs: EXPERIMENT_MS }),
    ).toEqual([expect.stringMatching(/6000 ms.*8000/)]);
  });

  it('refuses an unknown commit', () => {
    expect(releaseRunProblems({ ...identity, commit: 'unknown' })).toEqual([
      expect.stringMatching(/commit/),
    ]);
  });

  it('lists every problem', () => {
    expect(
      releaseRunProblems({
        ...identity,
        commit: 'unknown',
        selectorTimeoutMs: EXPERIMENT_MS,
      }),
    ).toHaveLength(2);
  });
});

describe('healthMismatches', () => {
  const health = { gitSha: SHA, modelAlias: ALIAS };

  it('is empty when the gateway reports the same build and model', () => {
    expect(healthMismatches(identity, health)).toEqual([]);
  });

  it('names a different commit', () => {
    expect(
      healthMismatches(identity, { ...health, gitSha: OTHER_SHA }),
    ).toEqual([expect.stringMatching(/commit/)]);
  });

  it('names a different model alias', () => {
    expect(healthMismatches(identity, { ...health, modelAlias: 'x' })).toEqual([
      expect.stringMatching(/model alias/),
    ]);
  });

  it('names both, and a malformed response', () => {
    expect(
      healthMismatches(identity, { gitSha: OTHER_SHA, modelAlias: 'x' }),
    ).toHaveLength(2);
    expect(healthMismatches(identity, null)).toEqual([
      expect.stringMatching(/health/),
    ]);
    expect(healthMismatches(identity, { gitSha: 1 })).toEqual([
      expect.stringMatching(/health/),
    ]);
  });
});
