// What an evaluator run records about itself, and the checks that make a
// release score attributable to one build, one model, one deadline and one
// deployed gateway.
import type { GatewayProfile, RankerState } from '../../services/ask/health.ts';
import { gitShaFromEnv, UNKNOWN_SHA } from '../../services/ask/health.ts';
import {
  loopbackRankerOrigin,
  NO_RANKER_ADDRESS,
} from '../../services/ask/ranker-url.ts';
import { RELEASE_SELECTOR_TIMEOUT_MS } from '../../services/ask/selector-timeout.ts';

export type RunIdentity = {
  /** The one revision stamp and checkout agree on, or "unknown". */
  commit: string;
  modelRuntime: string;
  modelAlias: string;
  corpusVersion: string;
  selectorTimeoutMs: number;
  profile: GatewayProfile;
  ranker: RankerState;
  /** Where the ranker is reached (origin), or "none". */
  rankerAddress: string;
};

const HEX_SHA = /^[0-9a-f]{7,64}$/i;
const FULL_SHA = /^[0-9a-f]{40}$/;

export type CommitEvidence = {
  /** The checkout's HEAD, when the run has a git checkout. */
  head: string | undefined;
  /** Uncommitted changes in that checkout; undefined when it cannot be told. */
  dirty: boolean | undefined;
  /**
   * The source manifest shipped with an exported build context (see
   * eval-manifest.ts), checked against the files on disk; undefined when the
   * run has none.
   */
  manifest?: { commit: string | undefined; problems: readonly string[] };
};

/**
 * The revision of this run. The image stamp (ASK_GIT_SHA) only says what the
 * builder claimed; it is bound to the code by one of two sources: a git
 * checkout (clean, so HEAD is what runs) or a source manifest that matches the
 * files on disk. All the evidence present must agree. A stamp with neither
 * source, a checkout whose cleanliness cannot be told, and a supplied label
 * never make a known commit.
 */
export function resolveCommit(
  env: Record<string, string | undefined>,
  { head, dirty, manifest }: CommitEvidence,
) {
  const stamped = gitShaFromEnv(env);
  const stamp = stamped === UNKNOWN_SHA ? undefined : stamped.toLowerCase();
  const trimmed = head?.trim().toLowerCase();
  const checkout = trimmed && HEX_SHA.test(trimmed) ? trimmed : undefined;
  const source = manifest?.commit?.toLowerCase();
  const problems = (manifest?.problems ?? []).map(
    (problem) => `the source manifest: ${problem}`,
  );
  if (checkout && dirty === undefined)
    problems.push('git cannot tell whether the working tree is clean');
  if (dirty) problems.push('the working tree has uncommitted changes');
  const evidence = [stamp, checkout, source].filter(
    (value): value is string => value !== undefined,
  );
  const bound = checkout !== undefined || manifest !== undefined;
  if (new Set(evidence).size > 1) {
    problems.push(
      `the build stamp, checkout and source manifest disagree (${evidence.join(', ')})`,
    );
    return { commit: UNKNOWN_SHA, problems };
  }
  if (!evidence.length) {
    problems.push(
      'the commit is unknown: no ASK_GIT_SHA stamp, git checkout or source manifest',
    );
    return { commit: UNKNOWN_SHA, problems };
  }
  if (!bound) {
    problems.push(
      'the ASK_GIT_SHA stamp is not bound to the code: no git checkout and no source manifest',
    );
    return { commit: UNKNOWN_SHA, problems };
  }
  return { commit: evidence[0]!, problems };
}

/** What a release run refuses: another deadline, a doubtful commit, no health check. */
export function releaseRunProblems({
  identity,
  commitProblems,
  healthChecked,
}: {
  identity: RunIdentity;
  commitProblems: readonly string[];
  healthChecked: boolean;
}) {
  const problems = commitProblems.map((problem) => `--release: ${problem}`);
  if (identity.selectorTimeoutMs !== RELEASE_SELECTOR_TIMEOUT_MS)
    problems.push(
      `--release needs the ${RELEASE_SELECTOR_TIMEOUT_MS} ms selector deadline, not ${identity.selectorTimeoutMs} ms (unset ASK_SELECTOR_TIMEOUT_MS)`,
    );
  if (identity.commit !== UNKNOWN_SHA && !FULL_SHA.test(identity.commit))
    problems.push('--release needs the full 40-character commit SHA');
  if (!healthChecked)
    problems.push(
      '--release needs --health-url, the gateway under test; without it the run is development-only',
    );
  return problems;
}

const HEALTH_FIELDS = [
  ['gitSha', 'commit'],
  ['modelRuntime', 'model runtime'],
  ['modelAlias', 'model alias'],
  ['corpusVersion', 'corpus version'],
  ['selectorTimeoutMs', 'selector deadline'],
  ['profile', 'profile'],
  ['ranker', 'ranker'],
  ['rankerAddress', 'ranker address'],
] as const;

/** Every difference between this run and a gateway's /health response. */
export function healthMismatches(identity: RunIdentity, health: unknown) {
  const body = (health && typeof health === 'object' ? health : {}) as Record<
    string,
    unknown
  >;
  const expected: Record<(typeof HEALTH_FIELDS)[number][0], unknown> = {
    gitSha: identity.commit,
    modelRuntime: identity.modelRuntime,
    modelAlias: identity.modelAlias,
    corpusVersion: identity.corpusVersion,
    selectorTimeoutMs: identity.selectorTimeoutMs,
    profile: identity.profile,
    ranker: identity.ranker,
    rankerAddress: identity.rankerAddress,
  };
  const missing = HEALTH_FIELDS.filter(
    ([field]) => typeof body[field] !== typeof expected[field],
  ).map(([, label]) => label);
  if (missing.length)
    return [`the health response lacks or mistypes: ${missing.join(', ')}`];
  return HEALTH_FIELDS.filter(([field]) => body[field] !== expected[field]).map(
    ([field, label]) =>
      `${label} differs: run ${expected[field]}, gateway ${body[field]}`,
  );
}

const PROFILES: readonly GatewayProfile[] = ['native', 'container'];

/**
 * The deployment shape being certified (--profile). It is its own setting: how
 * the ranker is reached (ASK_RANKER_URL or the loopback worker) says nothing
 * about it, since a native gateway may use an HTTP ranker.
 */
export function parseProfile(value: string | undefined): GatewayProfile {
  if (value === undefined) return 'native';
  const profile = PROFILES.find((known) => known === value);
  if (!profile) throw new Error(`--profile must be ${PROFILES.join(' or ')}`);
  return profile;
}

/** The ranker a run scores through, as /health states it for a gateway. */
export function evaluatorRanker({
  url,
  gateway,
  rankPort,
}: {
  url: string | undefined;
  gateway: boolean;
  rankPort: number | undefined;
}): { ranker: RankerState; rankerAddress: string } {
  if (gateway && url) return { ranker: 'service', rankerAddress: url };
  if (gateway)
    return {
      ranker: 'loopback',
      rankerAddress: loopbackRankerOrigin(rankPort),
    };
  return { ranker: 'none', rankerAddress: NO_RANKER_ADDRESS };
}
