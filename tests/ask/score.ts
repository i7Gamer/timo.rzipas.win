// Scoring for the answer evaluation. Pure, so every rule is unit tested.
import { facts, isChatHistory } from '../../src/lib/ask/catalog.ts';
import type { AnswerStatus, ChatTurn } from '../../src/lib/ask/catalog.ts';
import type { Locale } from '../../src/i18n';

export interface Question {
  id: string;
  locale: Locale;
  question: string;
  history?: ChatTurn[];
  /** Any one of these sets answers; an empty set means "unknown" is right. */
  acceptableIds: string[][];
  /** Facts that may stand beside an acceptable set without being wrong. */
  alsoFine?: string[];
  /** The expected label, where the set records one. */
  status?: AnswerStatus;
  notes?: string;
}

export type Verdict =
  /** The needed facts and nothing wrong, or rightly told there is no answer. */
  | 'right'
  /** The needed facts, with an unrelated one beside them. */
  | 'extra'
  /** Facts, but not the needed ones. */
  | 'wrong'
  /** Told that the site has no answer although it does. */
  | 'missed';

/** What a release of the chat has to meet; services/ask/README.md cites it. */
export const LIMITS = {
  /** Share of questions that must be right. */
  minRight: 0.9,
  /** Share that may show a wrong fact: worse than admitting a gap. */
  maxWrong: 0.05,
  /** 95% of answers must take at most this long. */
  p95Ms: 2_000,
} as const;

export function judge(
  question: Question,
  got: readonly string[],
  status?: AnswerStatus,
): Verdict {
  const { acceptableIds, alsoFine = [] } = question;
  // "Related" tells the visitor that the site does not have the answer.
  if (!got.length || status === 'related')
    return acceptableIds.some((ids) => !ids.length) ? 'right' : 'missed';
  const covered = acceptableIds.filter(
    (ids) => ids.length && ids.every((id) => got.includes(id)),
  );
  if (!covered.length) return 'wrong';
  return covered.some((ids) =>
    got.every((id) => ids.includes(id) || alsoFine.includes(id)),
  )
    ? 'right'
    : 'extra';
}

/** Nearest-rank percentile; 0 without values. */
export function percentile(values: readonly number[], share: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * share) - 1] ?? 0;
}

export function summarize(rows: readonly { verdict: Verdict; ms: number }[]) {
  const count = (verdict: Verdict) =>
    rows.filter((row) => row.verdict === verdict).length;
  const total = rows.length;
  const right = count('right');
  const wrong = count('wrong');
  const p95Ms = percentile(
    rows.map(({ ms }) => ms),
    0.95,
  );
  return {
    total,
    right,
    extra: count('extra'),
    wrong,
    missed: count('missed'),
    p95Ms,
    accurate:
      total > 0 &&
      right >= total * LIMITS.minRight &&
      wrong <= total * LIMITS.maxWrong,
    fast: p95Ms <= LIMITS.p95Ms,
  };
}

/** Checks a question file, so a typo in a fact ID cannot pass as a miss. */
export function parseQuestions(data: unknown): Question[] {
  if (!Array.isArray(data)) throw new Error('A question set must be a list');
  const known = new Set(facts.map(({ id }) => id));
  const seen = new Set<string>();
  for (const entry of data as Question[]) {
    const { id, locale, question, history, acceptableIds, alsoFine } = entry;
    const fail = (reason: string) => {
      throw new Error(`Question ${id}: ${reason}`);
    };
    if (typeof id !== 'string' || seen.has(id)) fail('missing or repeated id');
    seen.add(id);
    if (locale !== 'en' && locale !== 'de') fail('locale must be en or de');
    if (typeof question !== 'string' || !question.trim())
      fail('question is empty');
    if (history !== undefined && !isChatHistory(history))
      fail('invalid history');
    if (!Array.isArray(acceptableIds) || !acceptableIds.length)
      fail('needs at least one acceptable set');
    for (const factId of [...acceptableIds.flat(), ...(alsoFine ?? [])])
      if (!known.has(factId)) fail(`unknown fact ${factId}`);
  }
  return data as Question[];
}
