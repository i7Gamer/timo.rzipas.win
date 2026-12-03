import { describe, expect, it } from 'vitest';
import {
  budgetSpent,
  MIN_BUDGET_MS,
  wholeBudgetMs,
} from '../../../tests/ask/budget.ts';

const FRACTIONAL_CLOCK_BUDGET = 119_999.99301899999;
const JUST_UNDER_ONE = MIN_BUDGET_MS - Number.EPSILON;

describe('wholeBudgetMs', () => {
  it('rounds a fractional budget down to whole milliseconds', () => {
    expect(wholeBudgetMs(FRACTIONAL_CLOCK_BUDGET)).toBe(119_999);
    expect(wholeBudgetMs(MIN_BUDGET_MS + 0.9)).toBe(MIN_BUDGET_MS);
  });

  it('keeps a whole budget as it is', () => {
    expect(wholeBudgetMs(MIN_BUDGET_MS)).toBe(MIN_BUDGET_MS);
    expect(wholeBudgetMs(60_000)).toBe(60_000);
  });

  it.each([0, JUST_UNDER_ONE, -5, Number.NaN, Infinity, -Infinity])(
    'treats %s as spent, never as "no timeout"',
    (budget) => {
      expect(wholeBudgetMs(budget)).toBeNull();
      expect(budgetSpent(budget)).toBe(true);
    },
  );

  it('is not spent while one whole millisecond is left', () => {
    expect(budgetSpent(MIN_BUDGET_MS)).toBe(false);
  });
});
