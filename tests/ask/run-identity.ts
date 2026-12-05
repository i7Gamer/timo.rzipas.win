// What an evaluator run records about itself, and the checks that make a
// release score attributable to one build, one model, one deadline and one
// deployed gateway.
import type { GatewayProfile, RankerState } from '../../services/ask/health.ts';
import { gitShaFromEnv, UNKNOWN_SHA } from '../../services/ask/health.ts';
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
};

const HEX_SHA = /^[0-9a-f]{7,64}$/i;
const FULL_SHA = /^[0-9a-f]{40}$/;

export type CommitEvidence = {
  /** The checkout's HEAD, when the run has a git checkout. */
  head: string | undefined;
  /** Uncommitted changes in that checkout, when there is one. */
  dirty: boolean | undefined;
};

/**
 * The revision of this run. Both the image stamp (ASK_GIT_SHA) and a git
 * checkout are evidence; neither overrides the other, and a stamp alone is
 * no proof of a clean tree. A supplied label is never a fallback.
 */
export function resolveCommit(
  env: Record<string, string | undefined>,
  { head, dirty }: CommitEvidence,
) {
  const stamped = gitShaFromEnv(env);
  const stamp = stamped === UNKNOWN_SHA ? undefined : stamped.toLowerCase();
  const checkout = head?.trim().toLowerCase();
  const known = checkout && HEX_SHA.test(checkout) ? checkout : undefined;
  const problems: string[] = [];
  let commit = UNKNOWN_SHA;
  if (stamp && known && stamp !== known)
    problems.push(
      `the build stamp ${stamp} and the checkout ${known} disagree (ASK_GIT_SHA)`,
    );
  else if (stamp ?? known) commit = (stamp ?? known)!;
  else
    problems.push(
      'the commit is unknown: no ASK_GIT_SHA stamp and no git checkout',
    );
  if (dirty) problems.push('the working tree has uncommitted changes');
  return { commit, problems };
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
