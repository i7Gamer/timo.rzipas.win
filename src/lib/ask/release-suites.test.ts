// The pinned release suites: sizes are named data, checked against the files.
import { describe, expect, it } from 'vitest';
import {
  DEV_QUESTIONS_FILE,
  RELEASE_SIZES,
  RELEASE_SUITES,
  releaseSuiteProblems,
} from '../../../tests/ask/release-suites.ts';

describe('release suites', () => {
  it('pins the dev set at 120 and the historical sets at their sizes', () => {
    expect(RELEASE_SIZES).toEqual({
      'dev-questions': 120,
      'held-out': 48,
      original: 32,
      paraphrases: 8,
    });
  });

  it('derives every suite from its checked-in file at the pinned size', () => {
    expect(releaseSuiteProblems(RELEASE_SUITES)).toEqual([]);
    for (const { suite, size, keys } of RELEASE_SUITES) {
      expect(keys, suite).toHaveLength(size);
      expect(new Set(keys).size, suite).toBe(size);
    }
  });

  it('names the dev file the evaluator loads in release mode', () => {
    expect(DEV_QUESTIONS_FILE).toMatch(/dev-questions\.json$/);
  });

  it('reports a suite whose file no longer matches its pinned size', () => {
    const [first, ...rest] = RELEASE_SUITES;
    expect(
      releaseSuiteProblems([{ ...first, keys: first.keys.slice(1) }, ...rest]),
    ).toEqual([
      `suite ${first.suite}: file has ${first.size - 1} questions, pinned size is ${first.size}`,
    ]);
    expect(
      releaseSuiteProblems([
        { ...first, keys: [...first.keys.slice(1), first.keys[1]] },
        ...rest,
      ]),
    ).toEqual([`suite ${first.suite}: duplicate question ${first.keys[1]}`]);
  });
});
