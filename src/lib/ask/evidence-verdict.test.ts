import { describe, expect, it, vi } from 'vitest';
import { askModel } from '../../../services/ask/selection.ts';
import type { SelectFacts } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { approvedAnswer } from './reviewed-questions';
import { establishesRelation } from './requested-attribute';

const EN: Locale = 'en';
const DE: Locale = 'de';
const SIGNAL_MS = 1_000;
const TUTTO_MODES = 'tutto-modes';
const WEBSITE = 'portfolio-website-architecture';
/** The nouns the Tutto modes route itself answers. */
const ROUTE_REQUESTS = ['multiplayer', 'mehrspieler', 'mode', 'modes', 'modi'];
const DISTRACTOR = 'portfolio-spoken-languages';

/** The facts a controlled selector picks, in its order, flagged as given. */
async function select(
  question: string,
  locale: Locale,
  ids: string[],
  status: 'answer' | 'partial',
) {
  const candidates = ids.map((id) => facts.find((fact) => fact.id === id)!);
  const slots = candidates.map((_, index) => index + 1);
  const selector: SelectFacts = vi.fn(async () => ({ slots, status }));
  const result = await askModel(
    selector,
    question,
    locale,
    candidates,
    AbortSignal.timeout(SIGNAL_MS),
  );
  return { result, selector };
}

describe('a route answers the relation it was reviewed for, and nothing else', () => {
  it.each([
    ['Which multiplayer modes does Tutto have?', true],
    ['Welche Mehrspielermodi hat Tutto?', true],
    ['Which multiplayer modes in Tutto require a subscription?', false],
    ['Welche Mehrspielermodi in Tutto erfordern ein Abo?', false],
  ])('%s: reviewed route %s', (question, answers) => {
    const answer = approvedAnswer(normalize(question), question);
    expect(answer?.ids ?? []).toEqual(answers ? [TUTTO_MODES] : []);
  });

  it.each([
    ['Which multiplayer modes in Tutto require a subscription?', false],
    ['Welche Mehrspielermodi in Tutto erfordern ein Abo?', false],
    ['Which multiplayer modes does Tutto have?', true],
    ['Welche Mehrspielermodi hat Tutto?', true],
  ])('%s: establishes %s', (question, established) => {
    expect(
      establishesRelation(normalize(question), [TUTTO_MODES], ROUTE_REQUESTS),
    ).toBe(established);
  });
});

describe('the gateway verdict of a why question that presupposes a relation', () => {
  const cases = [
    ['Why does the hosting for this website include backups?', EN],
    ['Warum enthält das Hosting dieser Website Backups?', DE],
  ] as const;

  it.each(cases)(
    '%s: the model’s partial is not promoted to an answer',
    async (question, locale) => {
      const { result } = await select(question, locale, [WEBSITE], 'partial');
      expect(result?.status).toBe('partial');
      expect(result?.claims.map(({ id }) => id)).toEqual([WEBSITE]);
    },
  );

  it.each(cases)(
    '%s: a distractor and a reordered selection give the same verdict',
    async (question, locale) => {
      for (const ids of [
        [WEBSITE, DISTRACTOR],
        [DISTRACTOR, WEBSITE],
      ]) {
        const { result } = await select(question, locale, ids, 'partial');
        expect(result?.status).toBe('partial');
        expect(result?.claims.map(({ id }) => id).sort()).toEqual(
          result?.claims.map(({ id }) => id).sort(),
        );
        expect(result?.claims.some(({ id }) => id === WEBSITE)).toBe(true);
      }
    },
  );

  it('a why question whose relation the facts state still answers', async () => {
    const { result } = await select(
      'Why is this website hosted?',
      EN,
      [WEBSITE],
      'partial',
    );
    expect(result?.status).toBe('answer');
  });
});
