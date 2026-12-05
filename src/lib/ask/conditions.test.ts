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
    // Cache paraphrases
    ['with caching disabled', { cache: ['cold'] }],
    ['without caching', { cache: ['cold'] }],
    ['with the cache turned off', { cache: ['cold'] }],
    ['ohne Caching', { cache: ['cold'] }],
    ['Caching deaktiviert', { cache: ['cold'] }],
    ['bei deaktiviertem Caching', { cache: ['cold'] }],
    ['with caching', { cache: ['warm'] }],
    ['with cache', { cache: ['warm'] }],
    ['mit Caching', { cache: ['warm'] }],
    // Versions bind to their own role, whatever the order
    ['an old server with a new client', { client: ['new'], server: ['old'] }],
    [
      'der alte Server mit dem neuen Client',
      { client: ['new'], server: ['old'] },
    ],
    [
      'old and new Tutto clients against an old server',
      { client: ['new', 'old'], server: ['old'] },
    ],
    [
      'alte und neue Tutto-Clients gegen einen alten Server',
      { client: ['new', 'old'], server: ['old'] },
    ],
    [
      'an old client against a new server',
      { client: ['old'], server: ['new'] },
    ],
    ['the new client', { client: ['new'] }],
    // A shared qualifier after the nouns binds to every noun it follows
    [
      'when both the client and the server were new',
      { client: ['new'], server: ['new'] },
    ],
    [
      'when the server and the client were both new',
      { client: ['new'], server: ['new'] },
    ],
    [
      'als Client und Server beide neu waren',
      { client: ['new'], server: ['new'] },
    ],
    ['with a new client and server', { client: ['new'], server: ['new'] }],
    ['mit neuem Client und Server', { client: ['new'], server: ['new'] }],
    [
      'when the client was new and the server was old',
      { client: ['new'], server: ['old'] },
    ],
    [
      'als der Client neu und der Server alt war',
      { client: ['new'], server: ['old'] },
    ],
    ['a client that is new', { client: ['new'] }],
    // A version no role claims is kept, so no condition is never assumed
    ['a client that was somewhat new', { client: ['unbound'] }],
    ['einem Client, der ziemlich neu war', { client: ['unbound'] }],
    ['the server and the latest run', { server: ['unbound'] }],
    // A joined version phrase binds whole to its role, in either order
    [
      'against the old server for clients both new and old',
      { client: ['new', 'old'], server: ['old'] },
    ],
    [
      'against the old server for clients both old and new',
      { client: ['new', 'old'], server: ['old'] },
    ],
    [
      'with the new client for servers both new and old',
      { client: ['new'], server: ['new', 'old'] },
    ],
    ['for clients that are new and old', { client: ['new', 'old'] }],
    ['for clients that are new or old', { client: ['new', 'old'] }],
    [
      'gegen den alten Server fuer Clients sowohl neue als auch alte',
      { client: ['new', 'old'], server: ['old'] },
    ],
    ['fuer Clients sowohl alte als auch neue', { client: ['new', 'old'] }],
    ['fuer Clients die neu und alt sind', { client: ['new', 'old'] }],
    ['fuer Server die neu oder alt sind', { server: ['new', 'old'] }],
    // A version before the next role noun belongs to that noun, not the phrase
    [
      'the server was new and old clients failed',
      { client: ['old'], server: ['new'] },
    ],
    [
      'the client was new and the server was old',
      { client: ['new'], server: ['old'] },
    ],
    // Words that merely start like a version never name one
    ['although the client passed the server tests', {}],
    ['an alternative client and the server', {}],
    ['obwohl der Client die Server Tests bestand', {}],
    ['die Alternative zum Client und Server', {}],
    ['ein alternativer Client und die Altersgrenze des Servers', {}],
    ['the neutral server and the newsletter client', {}],
    [
      'der alte Client und der neue Server',
      { client: ['old'], server: ['new'] },
    ],
    // Cache misses are their own value, not a warm cache
    ['with cache misses', { cache: ['miss'] }],
    ['on cache misses', { cache: ['miss'] }],
    ['bei Cache Misses', { cache: ['miss'] }],
    ['bei Cache-Fehlzugriffen', { cache: ['miss'] }],
    ['with a warm cache and cache misses', { cache: ['warm', 'miss'] }],
    ['bei warmem Cache mit Cache Misses', { cache: ['warm', 'miss'] }],
    // A break word or a distant version never binds to the noun
    ['the new tests pass against an old server', { server: ['old'] }],
    ['a new, very very long way to the server', { server: ['unbound'] }],
    ['an old server, the client', { server: ['old'] }],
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
