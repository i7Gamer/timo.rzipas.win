// Fix 3, item 4: a suite switch must change the credited questions or be
// rejected, and the mandatory 5 plus the 240 set credit 245 without wording
// that says the 240 were not covered.
import { describe, expect, it } from 'vitest';
import {
  FINAL_SET_SIZE,
  describeSuite,
  manifestDigest,
} from '../../../tests/ask/receipt.ts';
import {
  SUITE_SWITCH_FLAGS,
  assertReleaseSuite,
  suiteSwitches,
} from '../../../tests/ask/suite-selection.ts';
import { phaseArgs } from '../../../tests/ask/release-run.ts';
import { SHA } from './release-evidence.ts';

const MANDATORY = 5;
const keys = (suite: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${suite}:q${index}#ff`);
const mandatory = [
  ...keys('packaged-warm', 2),
  ...keys('packaged-abstention', 1),
  ...keys('sentinel', 2),
];

describe('suite switches', () => {
  it('names every switch that selects questions', () => {
    expect(SUITE_SWITCH_FLAGS).toEqual([
      '--routing',
      '--misses',
      '--paraphrases',
      '--original',
      '--answers',
    ]);
  });

  it('finds the switches on a command line', () => {
    expect(suiteSwitches(['--http', 'x', '--routing', '--gate'])).toEqual([
      '--routing',
    ]);
    expect(suiteSwitches(['--gate'])).toEqual([]);
  });

  it.each(SUITE_SWITCH_FLAGS)(
    'rejects %s for a gate or recovery phase, which credits only its own manifest',
    (flag) => {
      for (const phase of ['--gate', '--recovery'])
        expect(() => assertReleaseSuite(['--http', 'x', flag, phase])).toThrow(
          new RegExp(`${flag}.*does not change the credited questions`),
        );
    },
  );

  it('accepts the switches for a run that is not a release phase', () => {
    expect(() =>
      assertReleaseSuite(['--http', 'x', '--routing']),
    ).not.toThrow();
  });

  it('accepts a phase without any switch', () => {
    expect(() => assertReleaseSuite(['--http', 'x', '--gate'])).not.toThrow();
  });

  it('the release command refuses a switch before anything starts', () => {
    expect(() =>
      phaseArgs(['--candidate-sha', SHA, '--routing'], 'gate', 'g.json'),
    ).toThrow(/--routing.*does not change the credited questions/);
  });
});

describe('suite coverage description', () => {
  it('credits 245 for the mandatory five plus the 240 set', () => {
    const suite = describeSuite(
      [...mandatory, ...keys('final-240', FINAL_SET_SIZE)],
      keys('final-240', FINAL_SET_SIZE),
    );
    expect(mandatory).toHaveLength(MANDATORY);
    expect(suite.total).toBe(MANDATORY + FINAL_SET_SIZE);
    expect(suite.total).toBe(245);
    expect(suite.cases['final-240']).toBe(FINAL_SET_SIZE);
  });

  it('does not say the 240 set is untested when it ran', () => {
    const suite = describeSuite(
      [...mandatory, ...keys('final-240', FINAL_SET_SIZE)],
      keys('final-240', FINAL_SET_SIZE),
    );
    expect(suite.notCovered.join(' ')).not.toMatch(/240/);
    expect(suite.covers.join(' ')).toMatch(/final-240.*240 questions/);
  });

  it('says the 240 set is untested when only the mandatory cases ran', () => {
    const suite = describeSuite(mandatory);
    expect(suite.total).toBe(MANDATORY);
    expect(suite.notCovered.join(' ')).toMatch(/240-question final set/);
  });

  it('does not credit a smaller extra set as the 240 set', () => {
    const suite = describeSuite([...mandatory, ...keys('dev-120', 120)]);
    expect(suite.notCovered.join(' ')).toMatch(/240-question final set/);
    expect(suite.covers.join(' ')).toMatch(/dev-120.*120 questions/);
  });
});

describe('exact fixture manifest', () => {
  it('has the same digest whatever the order', () => {
    expect(manifestDigest(mandatory)).toBe(
      manifestDigest([...mandatory].reverse()),
    );
    expect(manifestDigest(mandatory)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when a question is added or replaced', () => {
    const base = manifestDigest(mandatory);
    expect(manifestDigest([...mandatory, 'extra:q#aa'])).not.toBe(base);
    expect(manifestDigest([...mandatory.slice(1), 'extra:q#aa'])).not.toBe(
      base,
    );
  });

  it('is part of the suite description', () => {
    expect(describeSuite(mandatory).manifestDigest).toBe(
      manifestDigest(mandatory),
    );
  });
});
