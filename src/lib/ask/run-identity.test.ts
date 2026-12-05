import { describe, expect, it } from 'vitest';
import {
  evaluatorRanker,
  healthMismatches,
  parseProfile,
  releaseRunProblems,
  resolveCommit,
  type RunIdentity,
} from '../../../tests/ask/run-identity';

const SHA = 'b4e1db7a1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f';
const OTHER_SHA = '0123456789abcdef0123456789abcdef01234567';
const RELEASE_MS = 6000;
const RANKER = 'http://127.0.0.1:4535';
const EXPERIMENT_MS = 8000;

const identity: RunIdentity = {
  commit: SHA,
  modelRuntime: 'llama-server',
  modelAlias: 'gemma4-e4b@sha256-x',
  corpusVersion: 'v1',
  selectorTimeoutMs: RELEASE_MS,
  profile: 'native',
  ranker: 'loopback',
  rankerAddress: RANKER,
};
const health = {
  gitSha: SHA,
  modelRuntime: 'llama-server',
  modelAlias: 'gemma4-e4b@sha256-x',
  corpusVersion: 'v1',
  selectorTimeoutMs: RELEASE_MS,
  profile: 'native',
  ranker: 'loopback',
  rankerAddress: RANKER,
};
const clean = { head: SHA, dirty: false };

const noGit = { head: undefined, dirty: undefined };
const exported = (commit: string | undefined, problems: string[] = []) => ({
  ...noGit,
  manifest: { commit, problems },
});

describe('resolveCommit', () => {
  it('accepts a stamp and a clean checkout that agree', () => {
    expect(resolveCommit({ ASK_GIT_SHA: SHA }, clean)).toEqual({
      commit: SHA,
      problems: [],
    });
  });

  it('accepts a clean checkout alone', () => {
    expect(resolveCommit({}, clean)).toEqual({ commit: SHA, problems: [] });
  });

  it('accepts a stamp bound by a verified source manifest (an image has no checkout)', () => {
    expect(resolveCommit({ ASK_GIT_SHA: SHA }, exported(SHA))).toEqual({
      commit: SHA,
      problems: [],
    });
  });

  it('accepts a checkout and a manifest that agree', () => {
    expect(
      resolveCommit(
        { ASK_GIT_SHA: SHA },
        { ...clean, manifest: { commit: SHA, problems: [] } },
      ).problems,
    ).toEqual([]);
  });

  it('never accepts a stamp alone: nothing binds it to the code', () => {
    const result = resolveCommit({ ASK_GIT_SHA: SHA }, noGit);
    expect(result.commit).toBe('unknown');
    expect(result.problems).toEqual([expect.stringMatching(/not bound/)]);
  });

  it('never lets a stamp override a conflicting checkout', () => {
    const result = resolveCommit({ ASK_GIT_SHA: OTHER_SHA }, clean);
    expect(result.commit).toBe('unknown');
    expect(result.problems).toEqual([expect.stringMatching(/disagree/)]);
  });

  it.each([
    ['the stamp', { ASK_GIT_SHA: OTHER_SHA }, exported(SHA)],
    [
      'the checkout',
      {},
      { ...clean, manifest: { commit: OTHER_SHA, problems: [] } },
    ],
  ])('refuses a manifest that disagrees with %s', (_name, env, evidence) => {
    const result = resolveCommit(env, evidence);
    expect(result.commit).toBe('unknown');
    expect(result.problems).toEqual([expect.stringMatching(/disagree/)]);
  });

  it('passes on the manifest check problems and keeps them apart', () => {
    const result = resolveCommit(
      { ASK_GIT_SHA: SHA },
      exported(undefined, ['a file differs: src/x.ts']),
    );
    expect(result.problems).toEqual([
      'the source manifest: a file differs: src/x.ts',
    ]);
  });

  it('is unknown, with a problem, when there is no evidence', () => {
    const result = resolveCommit(
      { ASK_GIT_SHA: 'not-a-sha' },
      { head: 'junk', dirty: undefined },
    );
    expect(result.commit).toBe('unknown');
    expect(result.problems).toEqual([expect.stringMatching(/unknown/)]);
  });

  it('fails closed when git cannot tell whether the tree is clean', () => {
    const result = resolveCommit({}, { head: SHA, dirty: undefined });
    expect(result.commit).toBe(SHA);
    expect(result.problems).toEqual([expect.stringMatching(/cannot tell/)]);
  });

  it('flags a dirty tree but keeps the commit', () => {
    const result = resolveCommit({}, { head: SHA, dirty: true });
    expect(result.commit).toBe(SHA);
    expect(result.problems).toEqual([expect.stringMatching(/uncommitted/)]);
  });

  it('compares case-insensitively', () => {
    expect(
      resolveCommit({ ASK_GIT_SHA: SHA.toUpperCase() }, clean).problems,
    ).toEqual([]);
    expect(resolveCommit({}, exported(SHA.toUpperCase())).commit).toBe(SHA);
  });
});

describe('releaseRunProblems', () => {
  const ok = { identity, commitProblems: [], healthChecked: true };

  it('accepts the release deadline, a full commit and a health check', () => {
    expect(releaseRunProblems(ok)).toEqual([]);
  });

  it('refuses the experimental deadline', () => {
    expect(
      releaseRunProblems({
        ...ok,
        identity: { ...identity, selectorTimeoutMs: EXPERIMENT_MS },
      }),
    ).toEqual([expect.stringMatching(/6000 ms.*8000/)]);
  });

  it('refuses a commit problem', () => {
    expect(
      releaseRunProblems({
        ...ok,
        commitProblems: ['the working tree has uncommitted changes'],
      }),
    ).toEqual([expect.stringMatching(/uncommitted/)]);
  });

  it('refuses a short commit, but not an unknown one twice', () => {
    expect(
      releaseRunProblems({
        ...ok,
        identity: { ...identity, commit: SHA.slice(0, 7) },
      }),
    ).toEqual([expect.stringMatching(/40-character/)]);
    expect(
      releaseRunProblems({
        ...ok,
        identity: { ...identity, commit: 'unknown' },
      }),
    ).toEqual([]);
  });

  it('makes a run without --health-url development-only', () => {
    expect(releaseRunProblems({ ...ok, healthChecked: false })).toEqual([
      expect.stringMatching(/--health-url.*development-only/),
    ]);
  });
});

describe('healthMismatches', () => {
  it('is empty when every field matches', () => {
    expect(healthMismatches(identity, health)).toEqual([]);
  });

  it.each([
    ['gitSha', OTHER_SHA, /commit differs/],
    ['modelRuntime', 'ollama', /model runtime differs/],
    ['modelAlias', 'other', /model alias differs/],
    ['corpusVersion', 'v2', /corpus version differs/],
    [
      'selectorTimeoutMs',
      EXPERIMENT_MS,
      /selector deadline differs: run 6000, gateway 8000/,
    ],
    ['profile', 'container', /profile differs/],
    ['ranker', 'none', /ranker differs/],
    [
      'rankerAddress',
      'http://127.0.0.1:4515',
      /ranker address differs: run http:\/\/127\.0\.0\.1:4535, gateway http:\/\/127\.0\.0\.1:4515/,
    ],
  ])('names a different %s', (field, value, message) => {
    expect(healthMismatches(identity, { ...health, [field]: value })).toEqual([
      expect.stringMatching(message),
    ]);
  });

  it('names every differing field', () => {
    expect(
      healthMismatches(identity, {
        ...health,
        gitSha: OTHER_SHA,
        ranker: 'none',
      }),
    ).toHaveLength(2);
  });

  it('refuses a response from an older gateway without the new fields', () => {
    const old: Record<string, unknown> = { ...health };
    delete old.selectorTimeoutMs;
    delete old.ranker;
    expect(healthMismatches(identity, old)).toEqual([
      expect.stringMatching(/lacks or mistypes: selector deadline, ranker/),
    ]);
  });

  it.each([null, undefined, 'text', 7])('refuses %j', (value) => {
    expect(healthMismatches(identity, value)).toEqual([
      expect.stringMatching(/lacks or mistypes/),
    ]);
  });
});

describe('parseProfile', () => {
  it('defaults to native and takes the setting, never the ranker transport', () => {
    expect(parseProfile(undefined)).toBe('native');
    expect(parseProfile('native')).toBe('native');
    expect(parseProfile('container')).toBe('container');
  });

  it.each(['', 'Container', 'docker', 'service'])('refuses %j', (value) => {
    expect(() => parseProfile(value)).toThrow(/--profile must be/);
  });
});

describe('evaluatorRanker', () => {
  const SERVICE = 'http://ask-ranker:4515';
  it('names the ranker service when ASK_RANKER_URL is set, whatever the profile', () => {
    expect(
      evaluatorRanker({ url: SERVICE, gateway: true, rankPort: undefined }),
    ).toEqual({ ranker: 'service', rankerAddress: SERVICE });
  });

  it.each([
    [undefined, 'http://127.0.0.1:4515'],
    [4535, 'http://127.0.0.1:4535'],
  ])('names the loopback worker on port %s', (rankPort, address) => {
    expect(
      evaluatorRanker({ url: undefined, gateway: true, rankPort }),
    ).toEqual({ ranker: 'loopback', rankerAddress: address });
  });

  it.each([undefined, SERVICE])(
    'has none without a gateway run (url %s)',
    (url) => {
      expect(evaluatorRanker({ url, gateway: false, rankPort: 4535 })).toEqual({
        ranker: 'none',
        rankerAddress: 'none',
      });
    },
  );
});
