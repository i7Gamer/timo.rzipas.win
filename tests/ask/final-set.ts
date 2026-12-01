// The canonical final held-out set's keys: what a run must require, exactly,
// before the receipt may stop warning that the final set was not covered.
import { readFileSync } from 'node:fs';
import { parseQuestionSet } from './question-set.ts';
import { fixtureKey } from './receipt.ts';

export const FINAL_QUESTIONS_SUITE = 'final-questions';
const FINAL_QUESTIONS_FILE = new URL('./final-questions.json', import.meta.url);

/** The keys of `rows` read as the final set; by default the reviewed file. */
export function finalSetKeys(
  rows: unknown = JSON.parse(readFileSync(FINAL_QUESTIONS_FILE, 'utf8')),
) {
  return parseQuestionSet(rows, FINAL_QUESTIONS_SUITE).map(fixtureKey);
}
