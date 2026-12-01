import { describe, expect, it, vi } from 'vitest';
import {
  askModel,
  prepareQuestion,
  type SelectFacts,
} from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import {
  clauseSubjectScopes,
  questionClauses,
  reviewedCompoundClauses,
} from './reviewed-questions';

const SIGNAL_MS = 1_000;
const MISSING = 'additional-question';
const fact = (id: string) => facts.find((entry) => entry.id === id)!;

async function ask(
  question: string,
  locale: Locale,
  ids: readonly string[],
  status: 'answer' | 'partial' = 'answer',
) {
  const select: SelectFacts = vi.fn(async () => ({
    status,
    slots: ids.map((_, index) => index + 1),
  }));
  return askModel(
    select,
    question,
    locale,
    ids.map(fact),
    AbortSignal.timeout(SIGNAL_MS),
  );
}

// A pronoun or demonstrative object ("it", "this", "das") refers to the
// nearest unambiguous subject; with two competing subjects the clause stays
// open. One selected ID never answers a clause about a different subject.
const ambiguous = [
  [
    'What did the Coilwatch builder block? What does Timo do at Abacus? How did he fix it?',
    'en',
  ],
  [
    'What did the Coilwatch builder block? What does Timo do at Abacus? How did he fix this?',
    'en',
  ],
  [
    'What did the Coilwatch builder block? What does Timo do at Abacus? How did he fix that?',
    'en',
  ],
  [
    'Was hat der Coilwatch-Builder blockiert? Was macht Timo bei Abacus? Wie hat er das gelöst?',
    'de',
  ],
  [
    'Was hat der Coilwatch-Builder blockiert? Was macht Timo bei Abacus? Wie hat er das lösen können?',
    'de',
  ],
  [
    'Was hat der Coilwatch-Builder blockiert? Was macht Timo bei Abacus? Wie hat er es gelöst?',
    'de',
  ],
] as const;

describe('a pronoun or "this" never picks one of two subjects', () => {
  it.each(ambiguous)('%s', async (question, locale) => {
    const clauses = questionClauses(question);
    const last = reviewedCompoundClauses(clauses, normalize(question)).at(-1)!;
    expect([...last.reviewed.ids, ...last.modelIds]).toEqual([]);
    const result = await ask(
      question,
      locale,
      ['coilwatch-push-notifications', 'abacus-workflow'],
      'answer',
    );
    expect(result?.status).toBe('partial');
    expect(result?.missing).toBe(MISSING);
  });

  it.each([
    'What does Timo do at Abacus? How did he fix this?',
    'Was macht Timo bei Abacus? Wie hat er das gelöst?',
  ])('a single subject is the object: %s', (question) => {
    const scopes = clauseSubjectScopes(
      questionClauses(question),
      normalize(question),
    );
    expect(scopes.at(-1)).toContain('abacus');
  });

  it.each([
    [
      'Welchen Beleg-Workflow betreut Timo im ERP, und hat er dafür automatisierte Tests geschrieben?',
      'de',
    ],
    [
      'Which ERP workflow does Timo handle, and did he write automated tests for this?',
      'en',
    ],
  ] as const)('positive control credits both facts: %s', (question, locale) => {
    const credited = reviewedCompoundClauses(
      questionClauses(question),
      normalize(question),
    ).flatMap(({ reviewed, modelIds }) => [...reviewed.ids, ...modelIds]);
    expect(credited).toContain('abacus-tests');
    const prepared = prepareQuestion(question, locale);
    if (prepared.fallback.status === 'unknown')
      expect(prepared.candidates.map(({ id }) => id)).toEqual(
        expect.arrayContaining(['abacus-workflow', 'abacus-tests']),
      );
  });
});
