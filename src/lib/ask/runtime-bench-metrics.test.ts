import { describe, expect, it } from 'vitest';
import { SELECTOR_TIMEOUT_MS } from '../../../tests/ask/runtime-bench/config.ts';
import {
  byLocale,
  classifyAnswer,
  outcomeOfError,
  percentile,
  summarize,
  type Sample,
} from '../../../tests/ask/runtime-bench/metrics.ts';

const sample = (overrides: Partial<Sample> = {}): Sample => ({
  id: 'case',
  locale: 'en',
  ms: 100,
  outcome: 'validated',
  correct: true,
  unsupported: false,
  ...overrides,
});

describe('percentile', () => {
  it('returns null without values', () => {
    expect(percentile([], 0.95)).toBeNull();
  });
  it('uses the nearest rank on unsorted input', () => {
    const values = [5, 1, 4, 2, 3, 6, 7, 8, 9, 10];
    expect(percentile(values, 0.5)).toBe(5);
    expect(percentile(values, 0.95)).toBe(10);
    expect(percentile(values, 0.9)).toBe(9);
  });
  it('returns the only value for any percentile', () => {
    expect(percentile([42], 0.95)).toBe(42);
    expect(percentile([42], 0)).toBe(42);
  });
  it('does not reorder the caller array', () => {
    const values = [3, 1, 2];
    percentile(values, 0.5);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe('outcomeOfError', () => {
  it('treats timeout and abort errors as timeouts', () => {
    expect(outcomeOfError(new DOMException('t', 'TimeoutError'))).toBe(
      'timeout',
    );
    expect(outcomeOfError(new DOMException('a', 'AbortError'))).toBe('timeout');
  });
  it('treats anything else as an error', () => {
    expect(outcomeOfError(new Error('boom'))).toBe('error');
    expect(outcomeOfError('text')).toBe('error');
    expect(outcomeOfError(undefined)).toBe('error');
  });
});

describe('classifyAnswer', () => {
  const answer = { status: 'answer', acceptableIds: [['a'], ['a', 'b']] };
  const result = (status: string, ...ids: string[]) => ({
    status,
    claims: ids.map((id) => ({ id })),
  });

  it('marks nothing for a missing result', () => {
    expect(classifyAnswer(answer, null)).toEqual({
      correct: false,
      unsupported: false,
    });
  });
  it('accepts any acceptable id set with the right status', () => {
    expect(classifyAnswer(answer, result('answer', 'a'))).toEqual({
      correct: true,
      unsupported: false,
    });
    expect(classifyAnswer(answer, result('answer', 'b', 'a'))).toEqual({
      correct: true,
      unsupported: false,
    });
  });
  it('is wrong but supported when the status differs', () => {
    expect(classifyAnswer(answer, result('partial', 'a'))).toEqual({
      correct: false,
      unsupported: false,
    });
  });
  it('is wrong but supported for an incomplete set of acceptable facts', () => {
    expect(classifyAnswer(answer, result('answer', 'b'))).toEqual({
      correct: false,
      unsupported: false,
    });
  });
  it('flags a selected fact that is not acceptable', () => {
    expect(classifyAnswer(answer, result('answer', 'a', 'zzz'))).toEqual({
      correct: false,
      unsupported: true,
    });
  });
  it('flags any fact when unknown was expected', () => {
    const unknown = { status: 'unknown', acceptableIds: [[]] };
    expect(classifyAnswer(unknown, result('answer', 'a'))).toEqual({
      correct: false,
      unsupported: true,
    });
  });
  it('accepts an empty answer when unknown was expected', () => {
    const unknown = { status: 'unknown', acceptableIds: [[]] };
    expect(classifyAnswer(unknown, result('unknown'))).toEqual({
      correct: true,
      unsupported: false,
    });
  });
});

describe('summarize', () => {
  it('reports empty groups without numbers', () => {
    expect(summarize([])).toEqual({
      n: 0,
      validated: 0,
      invalid: 0,
      timeouts: 0,
      errors: 0,
      correct: 0,
      accuracy: null,
      unsupported: 0,
      medianMs: null,
      p95Ms: null,
      allAttemptP95Ms: null,
      completionRate: null,
    });
  });

  it('counts outcomes and times only validated answers', () => {
    const stats = summarize([
      sample({ ms: 100 }),
      sample({ ms: 300, correct: false, unsupported: true }),
      sample({ ms: 6000, outcome: 'timeout', correct: false }),
      sample({ ms: 50, outcome: 'invalid', correct: false }),
      sample({ ms: 70, outcome: 'error', correct: false }),
    ]);
    expect(stats).toEqual({
      n: 5,
      validated: 2,
      invalid: 1,
      timeouts: 1,
      errors: 1,
      correct: 1,
      accuracy: 0.2,
      unsupported: 1,
      medianMs: 100,
      p95Ms: 300,
      allAttemptP95Ms: SELECTOR_TIMEOUT_MS,
      completionRate: 0.4,
    });
  });

  it('has no timings when nothing validated', () => {
    const stats = summarize([sample({ outcome: 'timeout', correct: false })]);
    expect(stats).toMatchObject({ medianMs: null, p95Ms: null, accuracy: 0 });
  });
});

describe('byLocale', () => {
  it('splits EN and DE and combines both', () => {
    const groups = byLocale([
      sample({ locale: 'en' }),
      sample({ locale: 'de', correct: false }),
      sample({ locale: 'de' }),
    ]);
    expect(groups.en.n).toBe(1);
    expect(groups.de.n).toBe(2);
    expect(groups.de.accuracy).toBe(0.5);
    expect(groups.all.n).toBe(3);
  });
});
