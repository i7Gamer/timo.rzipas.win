import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  judge,
  parseQuestions,
  percentile,
  summarize,
  type Question,
  type Verdict,
} from '../../../tests/ask/score';

const question = (acceptableIds: string[][], alsoFine?: string[]) =>
  ({
    id: 'q',
    locale: 'en',
    question: 'x',
    acceptableIds,
    alsoFine,
  }) as Question;

describe('judge', () => {
  it.each([
    ['the needed fact', question([['a']]), ['a'], 'right'],
    [
      'one of several answers',
      question([['a'], ['b', 'c']]),
      ['c', 'b'],
      'right',
    ],
    ['a rightful unknown', question([[]]), [], 'right'],
    ['a fact that is also fine', question([['a']], ['b']), ['a', 'b'], 'right'],
    ['an unneeded fact', question([['a']]), ['a', 'b'], 'extra'],
    ['only half of an answer', question([['a', 'b']]), ['a'], 'wrong'],
    ['another fact', question([['a']]), ['b'], 'wrong'],
    ['a fact where there is none', question([[]]), ['a'], 'wrong'],
    ['also fine alone', question([['a']], ['b']), ['b'], 'wrong'],
    ['nothing', question([['a']]), [], 'missed'],
  ] as const)('%s', (_, asked, got, verdict) => {
    expect(judge(asked, got)).toBe(verdict);
  });

  it('takes "related" as saying that the site has no answer', () => {
    expect(judge(question([[]]), ['a'], 'related')).toBe('right');
    expect(judge(question([['a']]), ['a'], 'related')).toBe('missed');
  });
});

describe('summarize', () => {
  const rows = (verdicts: Partial<Record<Verdict, number>>, ms = 500) =>
    Object.entries(verdicts).flatMap(([verdict, count]) =>
      Array.from({ length: count }, () => ({
        verdict: verdict as Verdict,
        ms,
      })),
    );

  it('needs 90% right and at most 5% wrong', () => {
    expect(summarize(rows({ right: 18, missed: 1, wrong: 1 })).accurate).toBe(
      true,
    );
    expect(summarize(rows({ right: 17, extra: 3 })).accurate).toBe(false);
    expect(summarize(rows({ right: 18, wrong: 2 })).accurate).toBe(false);
    expect(summarize([]).accurate).toBe(false);
  });

  it('needs 95% of the answers within two seconds', () => {
    const slow = rows({ right: 1 }, 9_000);
    expect(summarize([...rows({ right: 19 }, 2_000), ...slow]).fast).toBe(true);
    expect(summarize([...rows({ right: 18 }), ...slow, ...slow]).fast).toBe(
      false,
    );
  });

  it('takes the nearest-rank percentile', () => {
    expect(percentile([3, 1, 2], 0.5)).toBe(2);
    expect(percentile([], 0.95)).toBe(0);
  });
});

describe('the question sets', () => {
  const read = (set: string) =>
    parseQuestions(
      JSON.parse(readFileSync(`tests/ask/questions/${set}.json`, 'utf8')),
    );

  it.each(['visitor', 'development', 'regression', 'broad', 'final'])(
    '%s names only known facts, in both languages',
    (set) => {
      const locales = read(set).map(({ locale }) => locale);
      expect(locales).toContain('en');
      expect(locales).toContain('de');
    },
  );

  it('keeps the independent questions out of the sets used for tuning', () => {
    const tuned = new Set(
      ['visitor', 'development', 'regression', 'broad']
        .flatMap(read)
        .filter(({ history }) => !history)
        .map((entry) => entry.question.toLowerCase()),
    );
    const repeated = read('final')
      .filter(({ history }) => !history)
      .filter((entry) => tuned.has(entry.question.toLowerCase()));
    expect(repeated).toEqual([]);
  });

  it.each([
    ['an unknown fact', { acceptableIds: [['invented']] }],
    ['an unknown language', { locale: 'fr' }],
    ['no accepted answer', { acceptableIds: [] }],
    ['an invented history', { history: [{ question: 'x', factIds: ['y'] }] }],
  ])('refuses a question with %s', (_, change) => {
    expect(() => parseQuestions([{ ...question([[]]), ...change }])).toThrow(
      /Question q/,
    );
  });
});
