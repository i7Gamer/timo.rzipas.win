// The Ask scorer. It runs the question sets through the in-process gateway
// (the production HTTP handler, a fresh quota per question) and prints a score
// table by suite and locale, p50/p95/max latency, miss reasons and the
// selector calls per question. The thresholds in score.ts decide the exit code.
//
//   node tests/ask/evaluate.ts                      native gateway + Granite (ASK_GRANITE=local)
//   node tests/ask/evaluate.ts --index              retrieval only, no model
//   node tests/ask/evaluate.ts --lexical            retrieval + selector, no ranker
//   ASK_RANKER_URL=http://ask-ranker:4515 node tests/ask/evaluate.ts
//                                                   score through a ranker service
//                                                   (inside its compose network);
//                                                   not with --rank-port or
//                                                   ASK_GRANITE=local
//
// Suites: --original --paraphrases --routing --misses --answers (default: all
// built-in suites). --questions <file> appends a reviewed question set,
// --report <file> writes the rows as JSON, --rank-port <port> picks the loopback
// ranker, --profile native|container names the deployment certified (default native),
// --baseline ignores approved-answers.json, --health-url <url> compares the gateway
// under test (its /health: commit, runtime, model alias, corpus, selector deadline,
// profile, ranker and its address) with this run and refuses any difference. The report records
// that identity. --release requires --health-url and a commit bound to the code:
// a clean git checkout, or the source manifest of an exported build context.
//
// Release: --release runs exactly the pinned suites (dev-questions, held-out,
// original, paraphrases; see release-suites.ts) through the gateway in one run
// and is the only run that can print "RELEASE thresholds passed". It takes no
// other suite, mode or --questions flag. Every other run is a diagnostic.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locale } from '../../src/i18n';
import {
  CLIENT_TIMEOUT,
  facts,
  validateResult,
  type AskResult,
} from '../../src/lib/ask/catalog.ts';
import { assertRoutingExpectations } from '../../src/lib/ask/routing-gate.ts';
import { corpusVersion } from '../../src/lib/ask/version.ts';
import { modelRuntime } from '../../services/ask/llama.ts';
import {
  parseRankPort,
  parseRankerUrl,
} from '../../services/ask/ranker-url.ts';
import { effectiveSelectorTimeout } from '../../services/ask/selector-timeout.ts';
import {
  graniteLocal,
  localPorts,
  LOOPBACK,
} from '../../services/ask/local-profile.ts';
import type { OllamaCall } from '../../services/ask/ollama.ts';
import {
  askModel,
  prepareQuestion,
  selectorCandidates,
} from '../../services/ask/selection.ts';
import {
  approvedAnswers,
  approvedExpectation,
} from './approved-expectations.ts';
import { checkManifestAt } from './eval-manifest.ts';
import {
  evaluatorRanker,
  healthMismatches,
  parseProfile,
  releaseRunProblems,
  resolveCommit,
  type RunIdentity,
} from './run-identity.ts';
import { missReason, missReasonCounts } from './miss-reason.ts';
import {
  DEV_QUESTIONS_FILE,
  RELEASE_SUITES,
  releaseSuiteProblems,
} from './release-suites.ts';
import {
  historyTurns,
  parseQuestionSet,
  type HistoryEntry,
} from './question-set.ts';
import { waitForRankerCorpus } from './ranker-check.ts';
import { chooseEvaluatorRanker } from './ranker-source.ts';
import {
  gatewayCalls,
  scoreReport,
  scoreTable,
  suiteResults,
} from './score.ts';
import heldOut from './held-out.json' with { type: 'json' };
import paraphrases from './paraphrases.json' with { type: 'json' };
import questions from './questions.json' with { type: 'json' };
import routing from './routing.json' with { type: 'json' };

const LEXICAL_TIMEOUT_MS = 6_000;
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const flags = process.argv.slice(2);
const has = (flag: string) => flags.includes(flag);
const valueOf = (flag: string) => {
  const index = flags.indexOf(flag);
  if (index < 0) return undefined;
  const value = flags[index + 1];
  if (!value || value.startsWith('--'))
    throw new Error(`${flag} requires a value`);
  return value;
};

const mode = has('--index')
  ? 'index'
  : has('--lexical')
    ? 'lexical'
    : 'gateway';
const rankerUrl = parseRankerUrl(process.env.ASK_RANKER_URL);
// The model clients read ASK_MODEL_RUNTIME and its settings when first
// imported, so only the modes that call a model import them: --index runs in
// a clean shell, a real gateway or --lexical still requires its settings.
const model =
  mode === 'index'
    ? undefined
    : {
        ...(await import('../../services/ask/ollama.ts')),
        ...(await import('../../services/ask/server.ts')),
      };
if (mode === 'gateway' && !graniteLocal && !rankerUrl)
  throw new Error(
    'Set ASK_GRANITE=local to exercise the native gateway and Granite fallback',
  );
const release = has('--release');
const RELEASE_EXCLUDES = [
  '--index',
  '--lexical',
  '--original',
  '--paraphrases',
  '--routing',
  '--misses',
  '--answers',
  '--baseline',
  '--questions',
];
if (release) {
  const clash = RELEASE_EXCLUDES.filter(has);
  if (clash.length)
    throw new Error(`--release cannot be combined with ${clash.join(' ')}`);
  const problems = releaseSuiteProblems(RELEASE_SUITES);
  if (problems.length)
    throw new Error('release suites are inconsistent: ' + problems.join('; '));
}
// The deadline, build and gateway this run is measured under. The revision is
// the image stamp and/or the git checkout; they must agree, and a release
// needs a clean tree and the gateway's own /health to match exactly.
const selectorTimeout = effectiveSelectorTimeout(
  process.env.ASK_SELECTOR_TIMEOUT_MS,
);
const git = (...args: string[]) => {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  }
};
const head = git('rev-parse', 'HEAD');
const status = head === undefined ? undefined : git('status', '--porcelain');
const { commit, problems: commitProblems } = resolveCommit(process.env, {
  head,
  dirty: status === undefined ? undefined : status.trim() !== '',
  manifest: checkManifestAt(REPO_ROOT),
});
const rankPort = parseRankPort(valueOf('--rank-port'), '--rank-port');
const identity: RunIdentity = {
  commit,
  modelRuntime: model ? modelRuntime(process.env) : 'none',
  modelAlias: model?.MODEL ?? 'none',
  corpusVersion,
  selectorTimeoutMs: selectorTimeout,
  profile: parseProfile(valueOf('--profile')),
  ...evaluatorRanker({
    url: rankerUrl,
    gateway: mode === 'gateway',
    rankPort,
  }),
};
const healthUrl = valueOf('--health-url');
if (release) {
  const problems = releaseRunProblems({
    identity,
    commitProblems,
    healthChecked: healthUrl !== undefined,
  });
  if (problems.length) throw new Error(problems.join('; '));
}
if (healthUrl) {
  const mismatches = healthMismatches(
    identity,
    await fetch(healthUrl, { signal: AbortSignal.timeout(LEXICAL_TIMEOUT_MS) })
      .then((response) => response.json())
      .catch(() => null),
  );
  if (mismatches.length)
    throw new Error('--health-url: ' + mismatches.join('; '));
}
const baseline = has('--baseline');
const reportPath = valueOf('--report');
const questionsFile = release ? DEV_QUESTIONS_FILE : valueOf('--questions');
const rankWithGranite = chooseEvaluatorRanker({
  url: process.env.ASK_RANKER_URL,
  graniteLocal,
  rankPort,
});
if (mode === 'gateway') await waitForRankerCorpus(rankWithGranite);

type Fixture = {
  suite: string;
  locale: string;
  question: string;
  status: string;
  acceptableIds: string[][];
  expectedMode?: AskResult['mode'];
  id?: string;
  family?: string;
  category?: string;
  history?: HistoryEntry[];
};
const basicFixtures = (
  suite: string,
  entries: readonly {
    locale: string;
    question: string;
    status: string;
    id?: string;
  }[],
): Fixture[] =>
  entries.map(({ id, ...fixture }) => ({
    ...fixture,
    suite,
    acceptableIds: [id ? [id] : []],
  }));
const original = basicFixtures('original', questions);
const extra = basicFixtures('paraphrases', paraphrases);
const suite = [
  ...original,
  ...extra,
  ...heldOut.map((fixture) => ({ ...fixture, suite: 'held-out' })),
];
const misses = new Set([
  'Was verhindert in SpotifyTracker nach einer langen Pause doppelte Wiedergaben?',
  'Which parts of SpotifyTracker did Timo rebuild, and what technology did he use?',
  'Which methods can the thesis tool use to analyse a schedule?',
]);
const selected: Fixture[] = has('--routing')
  ? basicFixtures('routing', routing)
  : has('--misses')
    ? suite.filter(({ question }) => misses.has(question))
    : has('--paraphrases')
      ? extra
      : has('--original')
        ? original
        : suite;
// A reviewed question set appends to the selected suites; it never replaces them.
const fixtureId = ({ suite, id, question }: Fixture) =>
  `${suite}:${id ?? question}`;
const appended: Fixture[] = questionsFile
  ? parseQuestionSet(
      JSON.parse(readFileSync(questionsFile, 'utf8')),
      basename(questionsFile, extname(questionsFile)),
    )
  : [];
const known = new Set(selected.map(fixtureId));
const withAppended = [
  ...selected,
  ...appended.filter((fixture) => !known.has(fixtureId(fixture))),
];
const fixtures: Fixture[] = has('--answers')
  ? basicFixtures('approved-answers', approvedAnswers)
  : withAppended.map((fixture) => {
      const update = baseline
        ? undefined
        : approvedExpectation(fixture.suite, fixture);
      return update
        ? {
            ...fixture,
            status: update.status,
            acceptableIds: [update.id ? [update.id] : []],
          }
        : fixture;
    });
const routingFixtures = fixtures.filter(({ suite }) => suite === 'routing');
if (routingFixtures.length && !baseline)
  assertRoutingExpectations(routingFixtures);

/**
 * One question through a fresh gateway. Selector and ranker calls are the
 * gateway's own counts (its response headers), never the wrapper invocations.
 */
async function runGateway(
  question: string,
  locale: Locale,
  history: ReturnType<typeof historyTurns>,
) {
  let selectorEvidenceIds: string[] = [];
  const { createGateway, selectWithOllama } = model!;
  const server = createGateway({
    rank: rankWithGranite,
    selectorTimeout,
    select: (...args) => {
      selectorEvidenceIds = args[2].map(({ id }) => id);
      return selectWithOllama(...args);
    },
  });
  server.listen(0, LOOPBACK);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const host = LOOPBACK + ':' + localPorts[locale];
  const body = JSON.stringify({
    question,
    locale,
    ...(history.length ? { history } : {}),
  });
  const start = performance.now();
  try {
    const response = await new Promise<{
      status: number;
      body: unknown;
      reportedCalls: number | null;
      selectorCalls: number | null;
      rankerCalls: number | null;
    }>((resolve, reject) => {
      const req = request(
        {
          host: LOOPBACK,
          port,
          path: '/api/ask',
          method: 'POST',
          agent: false,
          signal: AbortSignal.timeout(CLIENT_TIMEOUT),
          headers: {
            Host: host,
            Origin: 'http://' + host,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        async (reply) => {
          try {
            reply.setEncoding('utf8');
            let text = '';
            for await (const chunk of reply) text += chunk;
            const counts = gatewayCalls(reply.headers);
            resolve({
              status: reply.statusCode ?? 0,
              body: JSON.parse(text),
              reportedCalls: counts.combined,
              selectorCalls: counts.selector,
              rankerCalls: counts.ranker,
            });
          } catch (error) {
            reject(error);
          }
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    return {
      ...response,
      selectorEvidenceIds,
      ms: performance.now() - start,
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const rows = [];
for (const fixture of fixtures) {
  const { question } = fixture;
  const locale = fixture.locale === 'de' ? 'de' : 'en';
  const history = historyTurns(fixture.history, locale);
  const { fallback, candidates, semanticPool, compound } = prepareQuestion(
    question,
    locale,
    history,
  );
  const lexicalCandidates = candidates.map(({ id }) => id);
  let actual: AskResult | null = fallback;
  let httpStatus: number | null = null;
  let selectorEvidenceIds: string[] = [];
  let selectorCalls: number | null = 0;
  let rankerCalls: number | null = 0;
  let modelCalls: number | null | undefined;
  const ollamaCalls: OllamaCall[] = [];
  model?.setOllamaCallListener((call) => ollamaCalls.push(call));
  const start = performance.now();
  let ms;
  if (mode === 'gateway') {
    const response = await runGateway(question, locale, history);
    httpStatus = response.status;
    ms = response.ms;
    rankerCalls = response.rankerCalls;
    selectorCalls = response.selectorCalls;
    modelCalls = response.reportedCalls;
    selectorEvidenceIds = response.selectorEvidenceIds;
    actual =
      httpStatus === 200
        ? validateResult(response.body, locale, corpusVersion)
        : null;
    if (httpStatus === 200) assert.ok(actual, 'invalid gateway body');
  } else {
    // The gateway's own rule: without a ranker, broad topics are not offered.
    const offered = selectorCandidates(undefined, candidates);
    if (mode === 'lexical' && offered.length) {
      selectorEvidenceIds = offered.map(({ id }) => id);
      selectorCalls = 1;
      actual = await askModel(
        model!.selectWithOllama,
        question,
        locale,
        offered,
        AbortSignal.timeout(LEXICAL_TIMEOUT_MS),
        history,
        compound,
      ).catch(() => null);
    }
    ms = performance.now() - start;
  }
  model?.setOllamaCallListener(undefined);
  if (actual) assert.ok(validateResult(actual, locale, corpusVersion));
  const ids = actual?.claims.map(({ id }) => id) ?? [];
  const matchingIds = fixture.acceptableIds.find(
    (expected) =>
      expected.length === ids.length &&
      expected.every((id) => ids.includes(id)),
  );
  const match =
    (mode !== 'gateway' || httpStatus === 200) &&
    actual?.status === fixture.status &&
    (!fixture.expectedMode || actual?.mode === fixture.expectedMode) &&
    Boolean(matchingIds);
  const status = actual?.status ?? 'error';
  rows.push({
    suite: fixture.suite,
    ...(fixture.id ? { id: fixture.id } : {}),
    ...(fixture.family ? { family: fixture.family } : {}),
    ...(fixture.category ? { category: fixture.category } : {}),
    locale,
    question,
    ...(fixture.history ? { history: fixture.history } : {}),
    selectorCalls,
    rankerCalls,
    ...(modelCalls === undefined ? {} : { modelCalls }),
    ollamaCalls,
    expectedStatus: fixture.status,
    expectedMode: fixture.expectedMode,
    expectedIds: fixture.acceptableIds,
    lexicalCandidates,
    semanticPool,
    selectorEvidenceIds,
    httpStatus,
    status,
    resultMode: actual?.mode ?? null,
    ids,
    citations: actual?.sources ?? [],
    expectedCitationIds: [
      ...new Set(
        (matchingIds ?? fixture.acceptableIds[0])
          .map((id) => facts.find((fact) => fact.id === id)?.sourceId)
          .filter((id): id is NonNullable<typeof id> => Boolean(id)),
      ),
    ],
    match,
    missReason: missReason({
      match,
      httpStatus,
      expectedStatus: fixture.status,
      status,
      expectedIds: fixture.acceptableIds,
      ids,
      pool: [...lexicalCandidates, ...semanticPool, ...selectorEvidenceIds],
    }),
    ms: Math.round(ms),
  });
}

const report = scoreReport(rows, {
  release: release ? RELEASE_SUITES : undefined,
});
const missReasons = missReasonCounts(rows.map(({ missReason }) => missReason));
console.log(
  mode,
  baseline ? 'baseline' : 'approved',
  corpusVersion,
  rows.filter(({ match }) => match).length + '/' + rows.length,
);
console.table(
  scoreTable(rows).map(({ rate, ...group }) => ({
    ...group,
    rate: Math.round(rate * 100) + '%',
  })),
);
for (const line of report.lines) console.log(line);
console.log('miss reasons', missReasons);
if (has('--misses')) console.log(JSON.stringify(rows, null, 2));
else
  console.table(
    rows
      .filter(({ match }) => !match)
      .map(({ question, expectedStatus, expectedIds, status, ids }) => ({
        question,
        expected: [
          expectedStatus,
          expectedIds.map((set) => set.join('+')).join(' or '),
        ].join(' '),
        actual: [status, ...ids].join(' '),
      })),
  );
if (reportPath)
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        mode,
        release,
        ...identity,
        healthChecked: healthUrl !== undefined,
        certified: report.certified,
        corpusVersion,
        failures: report.failures,
        table: scoreTable(rows),
        suites: suiteResults(rows),
        missReasons,
        rows,
      },
      null,
      2,
    ) + '\n',
  );
process.exitCode = report.exitCode;
