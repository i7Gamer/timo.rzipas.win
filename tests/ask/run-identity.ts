// What an evaluator run records about itself, and the checks that make a
// release score attributable to one build, one model and one deadline.
import { gitShaFromEnv, UNKNOWN_SHA } from '../../services/ask/health.ts';
import { RELEASE_SELECTOR_TIMEOUT_MS } from '../../services/ask/selector-timeout.ts';

export type RunIdentity = {
  commit: string;
  modelAlias: string;
  selectorTimeoutMs: number;
};

const HEX_SHA = /^[0-9a-f]{7,64}$/i;

/** The build SHA (ASK_GIT_SHA), else the checkout's head, else "unknown". */
export function runIdentity({
  env,
  gitHead,
  modelAlias,
  selectorTimeoutMs,
}: {
  env: Record<string, string | undefined>;
  gitHead: () => string | undefined;
  modelAlias: string;
  selectorTimeoutMs: number;
}): RunIdentity {
  const fromEnv = gitShaFromEnv(env);
  const head = gitHead()?.trim();
  const commit =
    fromEnv !== UNKNOWN_SHA
      ? fromEnv
      : head && HEX_SHA.test(head)
        ? head
        : UNKNOWN_SHA;
  return { commit, modelAlias, selectorTimeoutMs };
}

/** What a release run refuses: another deadline, or an unknown build. */
export function releaseRunProblems(identity: RunIdentity) {
  const problems: string[] = [];
  if (identity.selectorTimeoutMs !== RELEASE_SELECTOR_TIMEOUT_MS)
    problems.push(
      `--release needs the ${RELEASE_SELECTOR_TIMEOUT_MS} ms selector deadline, not ${identity.selectorTimeoutMs} ms (unset ASK_SELECTOR_TIMEOUT_MS)`,
    );
  if (identity.commit === UNKNOWN_SHA)
    problems.push(
      '--release needs a known commit (ASK_GIT_SHA, or run inside the git checkout)',
    );
  return problems;
}

/** Differences between this run and a gateway's /health response. */
export function healthMismatches(identity: RunIdentity, health: unknown) {
  const body = (health ?? {}) as Record<string, unknown>;
  if (typeof body.gitSha !== 'string' || typeof body.modelAlias !== 'string')
    return ['the health response has no gitSha and modelAlias'];
  const problems: string[] = [];
  if (body.gitSha !== identity.commit)
    problems.push(
      `commit differs: run ${identity.commit}, gateway ${body.gitSha}`,
    );
  if (body.modelAlias !== identity.modelAlias)
    problems.push(
      `model alias differs: run ${identity.modelAlias}, gateway ${body.modelAlias}`,
    );
  return problems;
}
