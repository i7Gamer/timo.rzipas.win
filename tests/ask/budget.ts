// One rule for every time budget the evaluator hands to a process or an HTTP
// call. Clocks (performance.now) are fractional; execFile treats a timeout of
// 0 as "no timeout" and AbortSignal.timeout refuses fractions. So a budget
// reaches them only as a positive whole number of milliseconds, and a budget
// under one millisecond is spent: the call is not made at all.

/** The smallest budget a call may still run with. */
export const MIN_BUDGET_MS = 1;

/**
 * The budget as whole milliseconds (rounded down, never past the budget);
 * null when it is not a finite number or less than one millisecond is left.
 */
export function wholeBudgetMs(budgetMs: number): number | null {
  if (!Number.isFinite(budgetMs)) return null;
  const whole = Math.floor(budgetMs);
  return whole >= MIN_BUDGET_MS ? whole : null;
}

/** Whether a budget no longer allows any call. */
export const budgetSpent = (budgetMs: number) =>
  wholeBudgetMs(budgetMs) === null;
