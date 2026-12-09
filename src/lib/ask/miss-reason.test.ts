import { describe, expect, it } from 'vitest';
import {
  missReason,
  missReasonCounts,
  type MissInput,
} from '../../../tests/ask/miss-reason.ts';

const A = 'fact-a';
const B = 'fact-b';
const C = 'fact-c';

/** A row that answered exactly as expected; each test changes one part. */
const row = (overrides: Partial<MissInput> = {}): MissInput => ({
  match: false,
  httpStatus: 200,
  expectedStatus: 'answer',
  status: 'answer',
  expectedIds: [[A]],
  ids: [A],
  pool: [A],
  ...overrides,
});

describe('missReason', () => {
  it('gives no reason for a match', () => {
    expect(missReason(row({ match: true }))).toBeUndefined();
  });

  it('reports a failed request as an error', () => {
    expect(missReason(row({ httpStatus: 503, status: 'error' }))).toBe('error');
    expect(missReason(row({ httpStatus: null, status: 'error' }))).toBe(
      'error',
    );
  });

  it('reports an answer to a question with no expected facts', () => {
    expect(
      missReason(
        row({ expectedStatus: 'unknown', expectedIds: [[]], ids: [B] }),
      ),
    ).toBe('answered-unanswerable');
  });

  it('reports a selected fact outside every acceptable set', () => {
    expect(missReason(row({ ids: [A, B], pool: [A, B] }))).toBe('extra-fact');
  });

  it('reports a missing fact that never reached the selector', () => {
    expect(missReason(row({ expectedIds: [[A, B]], pool: [A] }))).toBe(
      'not-retrieved',
    );
  });

  it('reports a missing fact the selector had but did not pick', () => {
    expect(missReason(row({ expectedIds: [[A, B]], pool: [A, B] }))).toBe(
      'not-selected',
    );
    expect(missReason(row({ status: 'unknown', ids: [], pool: [A] }))).toBe(
      'not-selected',
    );
  });

  it('reports the right facts marked partial', () => {
    expect(missReason(row({ status: 'partial' }))).toBe('marked-partial');
  });

  it('reports any other status difference with the right facts', () => {
    expect(
      missReason(row({ expectedStatus: 'partial', status: 'answer' })),
    ).toBe('status-mismatch');
  });

  it('judges against the acceptable set closest to the selection', () => {
    // [B, C] shares two facts with the selection, so A is not "missing".
    expect(
      missReason(
        row({ expectedIds: [[A], [B, C]], ids: [B, C], pool: [A, B, C] }),
      ),
    ).toBe('status-mismatch');
  });
});

describe('missReasonCounts', () => {
  it('counts the reasons of the misses only', () => {
    expect(
      missReasonCounts([
        undefined,
        'marked-partial',
        'marked-partial',
        'error',
      ]),
    ).toEqual({ 'marked-partial': 2, error: 1 });
  });

  it('is empty when everything matched', () => {
    expect(missReasonCounts([undefined, undefined])).toEqual({});
  });
});
