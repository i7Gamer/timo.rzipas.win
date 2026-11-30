// The selector cases to replay: the model-gate sentinels and packaged warm
// fixtures from tests/ask/evaluate.ts (repeated here, because evaluate.ts runs
// on import and exports nothing) plus the reviewed development question set.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ChatTurn } from '../../../src/lib/ask/history.ts';
import type { Fact } from '../../../src/lib/ask/catalog.ts';
import { prepareQuestion } from '../../../services/ask/selection.ts';
import { approvedExpectation } from '../approved-expectations.ts';
import {
  historyTurns,
  parseQuestionSet,
  type HistoryEntry,
} from '../question-set.ts';
import type { BenchLocale, Expectation } from './metrics.ts';

export interface CaseFixture extends Expectation {
  suite: string;
  id?: string;
  locale: BenchLocale;
  question: string;
  history?: HistoryEntry[];
}

export interface BenchCase extends CaseFixture {
  id: string;
  turns: ChatTurn[];
  candidates: Fact[];
  compound: ReturnType<typeof prepareQuestion>['compound'];
}

const DEV_QUESTIONS = fileURLToPath(
  new URL('../dev-questions.json', import.meta.url),
);

const modelFixture = (
  suite: string,
  locale: BenchLocale,
  question: string,
  id: string,
): CaseFixture => ({
  suite,
  locale,
  question,
  status: 'answer',
  acceptableIds: [[id]],
});

/** The packaged warm fixtures (evaluate.ts PACKAGED_WARM_FIXTURES). */
export const COLD_FIXTURES: Record<BenchLocale, CaseFixture> = {
  en: modelFixture(
    'packaged-warm',
    'en',
    'Can you point me to a project where Timo used Python and Flask?',
    'spotify-python',
  ),
  de: modelFixture(
    'packaged-warm',
    'de',
    'In welchem Projekt hat Timo Python und Flask eingesetzt?',
    'spotify-python',
  ),
};

/** Questions only the local model answers (evaluate.ts MODEL_SENTINELS). */
const SENTINELS: CaseFixture[] = [
  modelFixture(
    'sentinel',
    'en',
    'How does SpotifyTracker recover missed plays?',
    'spotify-recovery',
  ),
  modelFixture(
    'sentinel',
    'de',
    'Wie trägt SpotifyTracker verpasste Wiedergaben nach?',
    'spotify-recovery',
  ),
];

const readSet = (path: string) =>
  parseQuestionSet(JSON.parse(readFileSync(path, 'utf8')), path).map(
    (fixture) => {
      const update = approvedExpectation(fixture.suite, fixture);
      return update
        ? {
            ...fixture,
            status: update.status,
            acceptableIds: [update.id ? [update.id] : []],
          }
        : fixture;
    },
  );

/** Gate fixtures first, then each question file; a repeat is dropped. */
export function loadFixtures(
  questionFiles: readonly string[] = [DEV_QUESTIONS],
): CaseFixture[] {
  const seen = new Set<string>();
  return [
    ...Object.values(COLD_FIXTURES),
    ...SENTINELS,
    ...questionFiles.flatMap(readSet),
  ].filter(({ locale, question }) => {
    const key = locale + '\n' + question;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Resolves the gateway's own evidence for each question and keeps those that
 * reach the model; questions the lexical route settles never call it.
 */
export function prepareCases(fixtures: readonly CaseFixture[]): BenchCase[] {
  return fixtures.flatMap((fixture) => {
    const turns = historyTurns(fixture.history, fixture.locale);
    const { candidates, compound } = prepareQuestion(
      fixture.question,
      fixture.locale,
      turns,
    );
    return candidates.length
      ? [
          {
            ...fixture,
            id:
              fixture.id ??
              `${fixture.suite}:${fixture.locale}:${fixture.question}`,
            turns,
            candidates,
            compound,
          },
        ]
      : [];
  });
}
