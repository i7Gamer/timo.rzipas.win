// The evaluator credits the 240-question final set only when its required keys
// are exactly the canonical file's keys: a substitute 240-row set is not it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FINAL_QUESTIONS_SUITE,
  finalSetKeys,
} from '../../../tests/ask/final-set.ts';
import { describeSuite, FINAL_SET_SIZE } from '../../../tests/ask/receipt.ts';

const FINAL_QUESTIONS = new URL(
  '../../../tests/ask/final-questions.json',
  import.meta.url,
);
const WARNING = /240-question final set/;
const MANDATORY = ['packaged-warm:q1#aa', 'packaged-warm:q2#bb'];

describe('finalSetKeys', () => {
  it('reads the canonical 240 keys of the final set', () => {
    const keys = finalSetKeys();
    expect(keys).toHaveLength(FINAL_SET_SIZE);
    expect(new Set(keys).size).toBe(FINAL_SET_SIZE);
    for (const key of keys)
      expect(key.startsWith(`${FINAL_QUESTIONS_SUITE}:`)).toBe(true);
  });

  it('credits a run that requires exactly those keys', () => {
    const keys = finalSetKeys();
    const suite = describeSuite([...MANDATORY, ...keys], keys);
    expect(suite.notCovered.join(' ')).not.toMatch(WARNING);
  });

  it('keeps the warning for a substitute 240-row set', () => {
    const rows = JSON.parse(readFileSync(FINAL_QUESTIONS, 'utf8')) as {
      question: string;
    }[];
    const substitute = finalSetKeys(
      rows.map((row) => ({ ...row, question: `${row.question} (changed)` })),
    );
    expect(substitute).toHaveLength(FINAL_SET_SIZE);
    const suite = describeSuite([...MANDATORY, ...substitute], finalSetKeys());
    expect(suite.notCovered.join(' ')).toMatch(WARNING);
  });

  it('keeps the warning when no final set is required at all', () => {
    const suite = describeSuite(MANDATORY, finalSetKeys());
    expect(suite.notCovered.join(' ')).toMatch(WARNING);
  });
});
