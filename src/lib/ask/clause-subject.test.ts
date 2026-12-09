import { describe, expect, it, vi } from 'vitest';
import { askModel, prepareQuestion } from '../../../services/ask/selection.ts';
import type { SelectFacts } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import {
  approvedAnswer,
  questionClauses,
  reviewedCompoundClauses,
} from './reviewed-questions';

const SIGNAL_MS = 1_000;
const ABACUS_TESTS = 'abacus-tests';
const MISSING = 'additional-question';

const cases = [
  {
    locale: 'en' as Locale,
    switched:
      'What does Timo do at Abacus? Was CARINI a team project? Did he write automated tests for it?',
    reversed:
      'What does Timo do at CARINI? Was Abacus a team project? Did he write automated tests for it?',
    control:
      'What does Timo do at Abacus? Did he write automated tests for it?',
  },
  {
    locale: 'de' as Locale,
    switched:
      'Was macht Timo bei Abacus? War CARINI ein Teamprojekt? Hat er dafür automatisierte Tests geschrieben?',
    reversed:
      'Was macht Timo bei CARINI? War Abacus ein Teamprojekt? Hat er dafür automatisierte Tests geschrieben?',
    control:
      'Was macht Timo bei Abacus? Hat er dafür automatisierte Tests geschrieben?',
  },
];

const credited = (question: string) =>
  reviewedCompoundClauses(questionClauses(question), normalize(question)).map(
    ({ reviewed, modelIds }) => [...reviewed.ids, ...modelIds],
  );

describe.each(cases)(
  'an "it" follow-up uses the preceding subject ($locale)',
  (c) => {
    it('gives the CARINI follow-up no Abacus test credit', () => {
      const [, , last] = credited(c.switched);
      expect(last).not.toContain(ABACUS_TESTS);
      const answer = approvedAnswer(normalize(c.switched), c.switched);
      expect(answer?.ids ?? []).not.toContain(ABACUS_TESTS);
    });

    it('marks only the follow-up missing', () => {
      const answer = approvedAnswer(normalize(c.switched), c.switched);
      expect(answer?.missing).toBe(MISSING);
      expect(answer?.ids).toContain('abacus-workflow');
    });

    it('credits Abacus tests when Abacus directly precedes "it"', () => {
      expect(credited(c.reversed)[2]).toContain(ABACUS_TESTS);
      expect(credited(c.control)[1]).toContain(ABACUS_TESTS);
    });

    it('keeps the follow-up missing offline and when the selector picks every fact', async () => {
      const { candidates, compound, fallback } = prepareQuestion(
        c.switched,
        c.locale,
      );
      expect(fallback.claims.map(({ id }) => id)).not.toContain(ABACUS_TESTS);
      expect(fallback.status).not.toBe('answer');
      const pool = [
        ...candidates,
        ...facts.filter(({ id }) => id === ABACUS_TESTS),
      ];
      const select: SelectFacts = vi.fn(async () => ({
        slots: pool.map((_, index) => index + 1),
        status: 'answer',
      }));
      const result = await askModel(
        select,
        c.switched,
        c.locale,
        pool,
        AbortSignal.timeout(SIGNAL_MS),
        undefined,
        compound,
      );
      expect(result?.claims.map(({ id }) => id) ?? []).not.toContain(
        ABACUS_TESTS,
      );
      expect(result?.status).not.toBe('answer');
    });
  },
);
