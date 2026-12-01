// Lane 1 P3: a fixture is identified by its stable id plus a fingerprint of
// its normalized input and expectation (history included), so two genuine
// follow-ups that share their words stay two required cases, and only a true
// duplicate collapses. The release suite is named, with what it does not cover.
import { describe, expect, it } from 'vitest';
import {
  describeSuite,
  fixtureFingerprint,
  fixtureKey,
  withExtras,
  RELEASE_SUITE_NAME,
  type FixtureIdentity,
} from '../../../tests/ask/receipt.ts';

const SUITE = 'held-out';
const QUESTION = 'And what about the second one?';
const base = {
  suite: SUITE,
  id: 'fu-1',
  locale: 'en',
  question: QUESTION,
  status: 'answer',
  acceptableIds: [['spotify-python']],
};
const turn = (question: string, answerIds: string[]) => ({
  question,
  answerIds,
});

describe('fixtureKey', () => {
  it('starts with the suite and the stable id', () => {
    expect(fixtureKey(base).startsWith(`${SUITE}:fu-1#`)).toBe(true);
  });

  it('falls back to the normalized question when there is no id', () => {
    const anonymous: FixtureIdentity = { ...base };
    delete anonymous.id;
    expect(
      fixtureKey({ ...anonymous, question: `  ${QUESTION}\n` }).startsWith(
        `${SUITE}:${QUESTION}#`,
      ),
    ).toBe(true);
  });

  it('keeps the same follow-up words after different earlier turns apart', () => {
    const a = {
      ...base,
      id: 'fu-a',
      history: [turn('Tell me about Flask', ['spotify-python'])],
    };
    const b = {
      ...base,
      id: 'fu-b',
      history: [turn('Tell me about Docker', ['spotify-recovery'])],
    };
    expect(fixtureKey(a)).not.toBe(fixtureKey(b));
  });

  it('separates the same id and words that differ only in history', () => {
    const a = { ...base, history: [turn('Q1', ['spotify-python'])] };
    const b = { ...base, history: [turn('Q2', ['spotify-python'])] };
    const c = { ...base, history: [turn('Q1', ['spotify-recovery'])] };
    expect(new Set([a, b, c].map(fixtureKey)).size).toBe(3);
  });

  it('separates the same words under a different expectation', () => {
    const other = {
      ...base,
      status: 'unknown',
      acceptableIds: [[] as string[]],
    };
    expect(fixtureKey(other)).not.toBe(fixtureKey(base));
  });

  it.each([
    ['locale', { locale: 'de' }],
    ['expected mode', { expectedMode: 'local' }],
    ['model-call requirement', { requiresModelCall: true }],
    ['question', { question: 'Another question?' }],
  ])('separates a different %s', (_name, change) => {
    expect(fixtureKey({ ...base, ...change })).not.toBe(fixtureKey(base));
  });

  it('is the same for whitespace-only differences in the question', () => {
    expect(
      fixtureKey({ ...base, question: ` And what   about\nthe second one?` }),
    ).toBe(fixtureKey({ ...base, question: 'And what about the second one?' }));
  });

  it('does not merge questions that differ only in case', () => {
    expect(fixtureKey({ ...base, question: QUESTION.toLowerCase() })).not.toBe(
      fixtureKey(base),
    );
  });

  it('ignores the order of acceptable ids and of alternatives', () => {
    const a = {
      ...base,
      acceptableIds: [['spotify-python', 'spotify-recovery'], ['spotify-code']],
    };
    const b = {
      ...base,
      acceptableIds: [['spotify-code'], ['spotify-recovery', 'spotify-python']],
    };
    expect(fixtureKey(a)).toBe(fixtureKey(b));
  });

  it('keeps the order of history turns', () => {
    const a = { ...base, history: [turn('A', []), turn('B', [])] };
    const b = { ...base, history: [turn('B', []), turn('A', [])] };
    expect(fixtureKey(a)).not.toBe(fixtureKey(b));
  });

  it('treats a missing and an empty history alike', () => {
    expect(fixtureKey({ ...base, history: [] })).toBe(fixtureKey(base));
  });

  it('fingerprints a bare suite and question', () => {
    const bare = { suite: 'routing', question: 'q1' };
    expect(fixtureFingerprint(bare)).toMatch(/^[0-9a-f]+$/);
    expect(fixtureKey(bare)).toBe(`routing:q1#${fixtureFingerprint(bare)}`);
  });
});

describe('withExtras', () => {
  const required: FixtureIdentity[] = [
    { ...base, suite: 'packaged-warm', id: undefined },
    { ...base, suite: 'sentinel', id: undefined, question: 'Another?' },
  ];

  it('appends extras and leaves the mandatory cases first', () => {
    const run = withExtras(required, [base]);
    expect(run.map(fixtureKey)).toEqual([
      ...required.map(fixtureKey),
      fixtureKey(base),
    ]);
  });

  it('drops an extra that is a genuine duplicate of a mandatory case', () => {
    expect(withExtras(required, [required[0]])).toHaveLength(2);
  });

  it('drops a genuine duplicate within the extras', () => {
    expect(withExtras(required, [base, { ...base }])).toHaveLength(3);
  });

  it('keeps two follow-ups with the same words and different history', () => {
    const a = { ...base, id: 'fu-a', history: [turn('Q1', [])] };
    const b = { ...base, id: 'fu-b', history: [turn('Q2', [])] };
    const run = withExtras(required, [a, b]);
    expect(run).toHaveLength(4);
    expect(new Set(run.map(fixtureKey)).size).toBe(4);
  });
});

describe('describeSuite', () => {
  const keys = (suite: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      fixtureKey({ suite, question: `q${index}` }),
    );

  it('names the release suite and counts its cases per suite', () => {
    const suite = describeSuite([
      ...keys('packaged-warm', 3),
      ...keys('sentinel', 2),
    ]);
    expect(suite.name).toBe(RELEASE_SUITE_NAME);
    expect(suite.total).toBe(5);
    expect(suite.cases).toEqual({ 'packaged-warm': 3, sentinel: 2 });
  });

  it('says what it covers', () => {
    const { covers } = describeSuite(keys('packaged-warm', 1));
    expect(covers.join(' ')).toMatch(/both languages/);
    expect(covers.join(' ')).toMatch(/outage/);
  });

  it('lists the broader suites a bare run does not cover', () => {
    const { notCovered } = describeSuite(keys('packaged-warm', 1));
    for (const name of ['original', 'paraphrases', 'routing', 'held-out'])
      expect(notCovered.join(' ')).toContain(name);
  });

  it('stops listing a suite once the run includes it', () => {
    const { notCovered } = describeSuite([
      ...keys('packaged-warm', 1),
      ...keys('held-out', 1),
    ]);
    expect(notCovered.join(' ')).not.toContain('held-out');
    expect(notCovered.join(' ')).toContain('paraphrases');
  });

  it('takes the suite as the text before the first colon', () => {
    const suite = describeSuite([
      fixtureKey({ suite: 'routing', question: 'Why: this?' }),
    ]);
    expect(suite.cases).toEqual({ routing: 1 });
  });
});
