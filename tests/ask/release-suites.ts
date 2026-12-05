// The suites a release run has to cover, as named data in one place. The
// sizes are pinned here; the keys come from the checked-in files, so a file
// that grows, shrinks or repeats a question is a visible, deliberate change.
import { fileURLToPath } from 'node:url';
import type { ReleaseSuite } from './score.ts';
import devQuestions from './dev-questions.json' with { type: 'json' };
import heldOut from './held-out.json' with { type: 'json' };
import paraphrases from './paraphrases.json' with { type: 'json' };
import questions from './questions.json' with { type: 'json' };

/** Required questions per release suite. */
export const RELEASE_SIZES = {
  'dev-questions': 120,
  'held-out': 48,
  original: 32,
  paraphrases: 8,
} as const;

/** The reviewed dev set the evaluator appends in release mode. */
export const DEV_QUESTIONS_FILE = fileURLToPath(
  new URL('./dev-questions.json', import.meta.url),
);

const byId = (entries: readonly { id: string }[]) =>
  entries.map(({ id }) => id);
const byQuestion = (entries: readonly { question: string }[]) =>
  entries.map(({ question }) => question);

export const RELEASE_SUITES: readonly ReleaseSuite[] = [
  {
    suite: 'dev-questions',
    size: RELEASE_SIZES['dev-questions'],
    keys: byId(devQuestions),
  },
  { suite: 'held-out', size: RELEASE_SIZES['held-out'], keys: byId(heldOut) },
  {
    suite: 'original',
    size: RELEASE_SIZES.original,
    keys: byQuestion(questions),
  },
  {
    suite: 'paraphrases',
    size: RELEASE_SIZES.paraphrases,
    keys: byQuestion(paraphrases),
  },
];

/** Where a file no longer matches its pinned size or repeats a question. */
export function releaseSuiteProblems(suites: readonly ReleaseSuite[]) {
  const problems: string[] = [];
  for (const { suite, size, keys } of suites) {
    if (keys.length !== size)
      problems.push(
        `suite ${suite}: file has ${keys.length} questions, pinned size is ${size}`,
      );
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key))
        problems.push(`suite ${suite}: duplicate question ${key}`);
      seen.add(key);
    }
  }
  return problems;
}
