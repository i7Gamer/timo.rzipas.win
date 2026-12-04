import { describe, expect, it } from 'vitest';
import { normalize } from './catalog';
import { CONDITIONS, conditionsMatch, namedConditions } from './conditions';

const named = (text: string) => namedConditions(normalize(text));

describe('namedConditions', () => {
  it.each([
    [
      'the new client against the old server',
      { client: ['new'], server: ['old'] },
    ],
    [
      'the old Tutto client against the new server',
      { client: ['old'], server: ['new'] },
    ],
    ['the archived server', { server: ['old'] }],
    [
      'der neue Client gegen den alten Server',
      { client: ['new'], server: ['old'] },
    ],
    [
      'der alte Tutto-Client gegen den neuen Server',
      { client: ['old'], server: ['new'] },
    ],
    ['with a cold cache', { cache: ['cold'] }],
    [
      'in a warm offline benchmark',
      { cache: ['warm'], environment: ['benchmark'] },
    ],
    ['bei kaltem Cache', { cache: ['cold'] }],
    ['im warmen Benchmark', { cache: ['warm'], environment: ['benchmark'] }],
    // Every requested value is kept, none is dropped
    ['the old server and the new server', { server: ['new', 'old'] }],
    ['a warm and a cold cache', { cache: ['warm', 'cold'] }],
    ['bei warmem und kaltem Cache', { cache: ['warm', 'cold'] }],
    // A disabled cache is no warm one
    ['with the cache disabled', { cache: ['cold'] }],
    ['with cache disabled', { cache: ['cold'] }],
    ['bei deaktiviertem Cache', { cache: ['cold'] }],
    ['ohne Cache', { cache: ['cold'] }],
    ['in production', { environment: ['production'] }],
    ['on the live system', { environment: ['production'] }],
    ['im Produktivbetrieb', { environment: ['production'] }],
    ['how many tests passed', {}],
    ['the client talks to the server', {}],
    ['it can play live music', {}],
  ])('"%s" names %j', (text, expected) => {
    expect(named(text)).toEqual(expected);
  });
});

describe('conditionsMatch', () => {
  it('matches a question that names no condition', () => {
    expect(conditionsMatch({}, undefined)).toBe(true);
    expect(conditionsMatch({}, { cache: 'warm' })).toBe(true);
  });

  it('matches a named condition the amount records', () => {
    expect(
      conditionsMatch({ client: ['new'] }, { client: 'new', server: 'old' }),
    ).toBe(true);
  });

  it('rejects a reversed or unrecorded condition', () => {
    expect(
      conditionsMatch({ client: ['old'] }, { client: 'new', server: 'old' }),
    ).toBe(false);
    expect(conditionsMatch({ cache: ['cold'] }, { cache: 'warm' })).toBe(false);
    expect(conditionsMatch({ cache: ['cold'] }, undefined)).toBe(false);
    expect(conditionsMatch({ server: ['new'] }, { cache: 'warm' })).toBe(false);
  });

  it('rejects a question that asks for two values of one condition', () => {
    expect(
      conditionsMatch({ cache: ['warm', 'cold'] }, { cache: 'warm' }),
    ).toBe(false);
  });

  it('compares a text that names the same values', () => {
    expect(
      conditionsMatch({ cache: ['warm', 'cold'] }, { cache: ['cold', 'warm'] }),
    ).toBe(true);
    expect(conditionsMatch({ cache: ['cold'] }, { cache: ['warm'] })).toBe(
      false,
    );
  });
});

describe('the closed set of conditions', () => {
  it('gives every value a cue regex', () => {
    for (const values of Object.values(CONDITIONS)) {
      for (const cues of Object.values(values)) {
        expect(cues).toBeInstanceOf(RegExp);
      }
    }
  });
});
