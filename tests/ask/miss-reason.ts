/**
 * Why an evaluated question missed, so a run shows where answers are lost:
 * before the selector (retrieval), in its choice, or in the final status.
 */
export type MissReason =
  /** The request failed or timed out. */
  | 'error'
  /** Facts were given for a question that expects none. */
  | 'answered-unanswerable'
  /** A selected fact is in no acceptable set: a wrong fact was shown. */
  | 'extra-fact'
  /** An expected fact never reached the selector. */
  | 'not-retrieved'
  /** The selector had the expected fact but did not pick it. */
  | 'not-selected'
  /** The right facts, but the answer was marked partial. */
  | 'marked-partial'
  /** The right facts with another status difference. */
  | 'status-mismatch';

export interface MissInput {
  match: boolean;
  httpStatus: number | null;
  expectedStatus: string;
  status: string;
  /** Acceptable fact sets; any one of them answers the question. */
  expectedIds: readonly (readonly string[])[];
  ids: readonly string[];
  /** Every fact the selector could have picked. */
  pool: readonly string[];
}

const HTTP_OK = 200;

/** The acceptable set that shares the most facts with the selection. */
function closestSet(
  expected: MissInput['expectedIds'],
  ids: readonly string[],
) {
  const overlap = (set: readonly string[]) =>
    set.filter((id) => ids.includes(id)).length;
  return expected.reduce<readonly string[]>(
    (best, set) => (overlap(set) > overlap(best) ? set : best),
    expected[0] ?? [],
  );
}

export function missReason(row: MissInput): MissReason | undefined {
  if (row.match) return undefined;
  if (row.status === 'error' || (row.httpStatus ?? HTTP_OK) !== HTTP_OK)
    return 'error';
  const expected = closestSet(row.expectedIds, row.ids);
  if (!expected.length && row.ids.length) return 'answered-unanswerable';
  if (row.ids.some((id) => !expected.includes(id))) return 'extra-fact';
  const missing = expected.filter((id) => !row.ids.includes(id));
  if (missing.some((id) => !row.pool.includes(id))) return 'not-retrieved';
  if (missing.length) return 'not-selected';
  return row.expectedStatus === 'answer' && row.status === 'partial'
    ? 'marked-partial'
    : 'status-mismatch';
}

/** How often each reason occurs; matches (no reason) are not counted. */
export function missReasonCounts(reasons: readonly (MissReason | undefined)[]) {
  const counts: Partial<Record<MissReason, number>> = {};
  for (const reason of reasons)
    if (reason) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}
