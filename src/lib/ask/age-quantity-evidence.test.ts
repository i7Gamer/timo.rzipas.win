// Age suitability and a requested quantity are claims of their own: the
// general multiplayer fact (local and online rooms) states neither an age
// range nor a player count, so it may answer only the multiplayer part.
import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { extractPage } from '../../../scripts/ask-content';
import { askModel } from '../../../services/ask/selection';
import { createGateway } from '../../../services/ask/server';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { CONDITIONS, type ConditionKey } from './conditions';
import { coversRequest } from './evidence-rule';
import {
  namesUnrecordedAge,
  namesUnstatedAmount,
  statesRequestedAmount,
  textBindsCount,
} from './requested-attribute';
import { METRIC_IDS } from './metrics';
import { findSiteContent, parseSiteContent } from './site-content';

const MODES = ['tutto-modes'];
const ORIGIN = 'http://127.0.0.1:4511';
const byId = (ids: readonly string[]) =>
  ids.map((id) => facts.find((fact) => fact.id === id)!);

/** Ages worded in ways no list of audience nouns would contain. */
const ages = [
  ['Can preschoolers play Tutto together online?', 'en'],
  ['Could a 7-year-old play Tutto together online?', 'en'],
  ['Could a seven-year-old play Tutto together online?', 'en'],
  ['Could a seven year old play Tutto together online?', 'en'],
  ['Can someone aged 7 play Tutto online?', 'en'],
  ['Can my 12 year old niece play Tutto online?', 'en'],
  ['Is Tutto online fine for toddlers?', 'en'],
  ['What age can play the Tutto online modes?', 'en'],
  ['Kann mein siebenjähriger Neffe Tutto online spielen?', 'de'],
  ['Kann meine siebenjährige Nichte Tutto online spielen?', 'de'],
  ['Kann ein 7-jähriges Kind Tutto online spielen?', 'de'],
  ['Kann ein Siebenjähriger Tutto online spielen?', 'de'],
  ['Kann mein Sohn mit 8 Jahren Tutto online spielen?', 'de'],
  ['Ab wie vielen Jahren kann man Tutto online spielen?', 'de'],
  ['Ab 7 Jahren Tutto online spielen?', 'de'],
  ['Können Kleinkinder Tutto online spielen?', 'de'],
  ['Können Vorschulkinder Tutto online zusammen spielen?', 'de'],
  ['Ab welchem Alter kann man Tutto online spielen?', 'de'],
] as const;

/** Multiplayer questions that name no age or audience. */
const plain = [
  ['Can people play Tutto together online?', 'en'],
  ['Does Tutto have multiplayer modes?', 'en'],
  ['Can friends play Tutto online together?', 'en'],
  ['Hat Tutto Mehrspielermodi?', 'de'],
  ['Können Freunde bei Tutto online gegeneinander spielen?', 'de'],
] as const;

const run = (question: string, locale: Locale) =>
  askModel(
    async () => ({ status: 'answer', slots: [1] }),
    question,
    locale,
    byId(MODES),
    new AbortController().signal,
  );

describe('namesUnrecordedAge', () => {
  it.each(ages)('finds the age in "%s"', (question) => {
    expect(namesUnrecordedAge(normalize(question), [])).toBe(true);
  });

  it.each(plain)('finds no age in "%s"', (question) => {
    expect(namesUnrecordedAge(normalize(question), [])).toBe(false);
  });

  it('accepts an age the facts record', () => {
    expect(
      namesUnrecordedAge(normalize('Is it for ages 7 and up?'), [
        'recommended',
        'ages',
      ]),
    ).toBe(false);
    expect(namesUnrecordedAge(normalize('Ab welchem Alter?'), ['alter'])).toBe(
      false,
    );
  });

  it.each([
    'How old is the Spotify rewrite?',
    'Did Timo work at Stadler for 7 years?',
    'Does Tutto support 4 players?',
    'Hat Timo 7 Projekte gebaut?',
    'Does a coding agent count as a passed test in the supervisor?',
    'Can agents run the Hearthcoil tests?',
    'Does the agency in the project use Python?',
    'Is there an agenda for the Hearthcoil supervisor?',
    'Is there an alternative to Tutto online rooms?',
    'Wenn ein Coding-Agent fertig meldet, zählt das als Test?',
    'Gibt es eine Alternative zu den Tutto Online Modi?',
  ])('does not mistake "%s" for an age', (question) => {
    expect(namesUnrecordedAge(normalize(question), [])).toBe(false);
  });
});

describe('age suitability is an independent claim', () => {
  it.each(ages)('%s is not covered by the modes fact', (question) => {
    expect(coversRequest(question, MODES)).toBe(false);
  });

  it.each(ages)(
    'keeps the multiplayer part of "%s" as partial',
    async (question, locale) => {
      const result = await run(question, locale);
      expect(result).toMatchObject({ status: 'partial' });
      expect(result?.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each(plain)('%s stays answered', async (question, locale) => {
    expect(coversRequest(question, MODES)).toBe(true);
    expect(await run(question, locale)).toMatchObject({ status: 'answer' });
  });
});

describe('a quantity the evidence does not state', () => {
  it.each([
    'How many people can play Tutto?',
    'How many players can join a Tutto room?',
    'Wie viele Leute können Tutto spielen?',
    'Wie viele Spieler passen in einen Tutto-Raum?',
  ])('%s is not covered by the modes fact', (question) => {
    expect(coversRequest(question, MODES)).toBe(false);
  });

  it.each([
    [
      'spotify-reconciliation-example',
      'In the SpotifyTracker regression test, how many real repeat listens must survive when the API resends the history?',
    ],
    [
      'spotify-reconciliation-example',
      'Wie viele echte Wiederholungen müssen im SpotifyTracker-Regressionstest erhalten bleiben, wenn die API den Verlauf erneut sendet?',
    ],
    [
      'hearthcoil-contribution',
      'From how many angles did he film those movements?',
    ],
    [
      'hearthcoil-contribution',
      'Aus wie vielen Blickwinkeln hat er diese Bewegungen gefilmt?',
    ],
  ])('stays covered when %s spells the number out: %s', (id, question) => {
    expect(coversRequest(question, [id])).toBe(true);
  });

  it('still needs a number when the fact names none', () => {
    expect(
      namesUnstatedAmount(normalize('How many people can play Tutto?'), MODES),
    ).toBe(true);
    expect(
      namesUnstatedAmount(
        normalize('Wie viele Leute können Tutto spielen?'),
        MODES,
      ),
    ).toBe(true);
  });

  it('does not take an article for a count', () => {
    expect(
      namesUnstatedAmount(normalize('How many rooms are there?'), MODES),
    ).toBe(true);
  });
});

/** The number is recorded, but for other experiment conditions than the question names. */
const CONDITION_NEGATIVES = [
  [
    'tutto-online-compatibility',
    'How many integration tests did the old Tutto client pass against the new server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Integrationstests hat der alte Tutto-Client gegen den neuen Server bestanden?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with a cold cache?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei kaltem Cache?',
  ],
  // Paired, disabled and production conditions: only one part is recorded
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with a warm cache versus a cold cache?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei warmem und kaltem Cache?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with the cache disabled?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei deaktiviertem Cache?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark in production?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark im Produktivbetrieb?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with the new client against the old server and with the old client against the new server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit dem neuen Client gegen den alten Server und mit dem alten Client gegen den neuen Server?',
  ],
  // Cache paraphrases that switch the cache off
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with caching disabled?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark without caching?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark ohne Caching?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei Caching deaktiviert?',
  ],
  // Old and new clients, or the reverse direction, in either phrasing
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with old and new clients against an old server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit alten und neuen Clients gegen einen alten Server?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with a new server and an old client?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit dem neuen Server und dem alten Client?',
  ],
  // A version stated after the nouns binds to every noun it follows
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed when both the client and the server were new?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden, als Client und Server beide neu waren?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed when the server and the client were both new?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden, als Server und Client beide neu waren?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with a new client and server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit neuem Client und Server?',
  ],
  // A joined version phrase binds whole: a fact for one version stays partial
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed against the old server for clients both new and old?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed against the old server for clients both old and new?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with the new client for servers both new and old?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden gegen den alten Server für Clients sowohl neue als auch alte?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden gegen den alten Server für Clients sowohl alte als auch neue?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit dem neuen Client für Server, die neu oder alt sind?',
  ],
  // A version qualifier that binds to no role never falls back to "no condition"
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with a client that was somewhat new?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit einem Client, der ziemlich neu war?',
  ],
  // Cache misses are their own condition, recorded on no fact
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with cache misses?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark on cache misses?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with a warm cache and cache misses?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei Cache Misses?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei Cache-Fehlzugriffen?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei warmem Cache mit Cache Misses?',
  ],
] as const;

/** Compound counts of which only one metric is recorded. */
const METRIC_COMPOUNDS = [
  [
    'tutto-online-compatibility',
    'How many tests passed or were skipped on the Tutto server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tests wurden auf dem Tutto-Server bestanden oder übersprungen?',
  ],
  [
    'hearthcoil-game',
    'How many players can play Hearthcoil against one another?',
  ],
  [
    'hearthcoil-game',
    'Wie viele Spieler können Hearthcoil gegeneinander spielen?',
  ],
] as const;

const isGerman = (question: string) =>
  /^(?:wie|aus wie|mit wie)\b/i.test(question);

/** The same facts asked under the conditions they record, or under none. */
const CONDITION_CONTROLS = [
  [
    'tutto-online-compatibility',
    'How many integration tests did the new Tutto client pass against the old server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Integrationstests hat der neue Tutto-Client gegen den alten Server bestanden?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with a warm cache?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark bei warmem Cache?',
  ],
  [
    'tutto-online-compatibility',
    'How many integration tests passed for Tutto’s network protocol?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Integrationstests hat das Tutto-Netzwerkprotokoll bestanden?',
  ],
] as const;

/** The counted noun matches, the metric (relation, outcome, qualifier) does not. */
const METRIC_NEGATIVES = [
  [
    'tutto-online-compatibility',
    'How many tests did not pass on the Tutto server?',
  ],
  [
    'tutto-online-compatibility',
    'How many tests didn’t pass on the Tutto server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tests hat der Tutto-Server nicht bestanden?',
  ],
  ['hearthcoil-game', 'How many online players can play Hearthcoil together?'],
  [
    'hearthcoil-game',
    'Wie viele Spieler können Hearthcoil online zusammen spielen?',
  ],
  ['hearthcoil-game', 'How many active players does Hearthcoil have?'],
  ['hearthcoil-game', 'Wie viele aktive Spieler hat Hearthcoil?'],
  ['hearthcoil-game', 'Wie viele Spieler haben Hearthcoil gekauft?'],
  ['hearthcoil-game', 'How many players bought Hearthcoil?'],
  ['hearthcoil-game', 'How many players does Hearthcoil have?'],
  ['tutto-online-compatibility', 'How many tests failed on the Tutto server?'],
  [
    'tutto-online-compatibility',
    'Wie viele Tests sind auf dem Tutto-Server fehlgeschlagen?',
  ],
  ['tutto-online-compatibility', 'How many tests does the Tutto server run?'],
  ...CONDITION_NEGATIVES,
  ...METRIC_COMPOUNDS,
  ['hearthcoil-game', 'How many online players can host Hearthcoil?'],
  [
    'hearthcoil-game',
    'Wie viele Spieler können Hearthcoil über das Netzwerk spielen?',
  ],
] as const;

/** Questions for a count the cited fact does not state, though it holds other numbers. */
const UNBOUND = [
  ['early-stadler', 'How many reports did Timo write at Stadler?'],
  ['early-stadler', 'Wie viele Berichte hat Timo bei Stadler geschrieben?'],
  ['early-stadler', 'How many people did Timo work with at Stadler?'],
  ['early-stadler', 'Mit wie vielen Kollegen hat Timo bei Stadler gearbeitet?'],
  ['early-stadler', 'How many years did Timo intern at Stadler?'],
  [
    'hearthcoil-contribution',
    'How many combat movements did Timo film for Hearthcoil?',
  ],
  [
    'hearthcoil-contribution',
    'Wie viele Kampfbewegungen hat Timo für Hearthcoil gefilmt?',
  ],
  ['hearthcoil-contribution', 'How many are there?'],
  ['hearthcoil-contribution', 'How many?'],
  ['myspeed-targets', 'How many test targets does MySpeed support?'],
  ...METRIC_NEGATIVES,
  ['hearthcoil-release-plan', 'How much does Hearthcoil cost?'],
] as const;

/** Counts a reviewed amount binds to the noun the question counts. */
const BOUND = [
  ['hearthcoil-game', 'How many players can play Hearthcoil together?'],
  [
    'hearthcoil-game',
    'Wie viele Spieler können Hearthcoil gleichzeitig spielen?',
  ],
  ['tutto-online-compatibility', 'How many compatibility tests passed?'],
  ['tutto-online-compatibility', 'How many tests passed on the Tutto server?'],
  [
    'tutto-online-compatibility',
    'Wie viele Tests hat der Tutto-Server bestanden?',
  ],
  ['hearthcoil-contribution', 'How many camera angles did he film?'],
  [
    'spotify-reconciliation-example',
    'How many real repeat listens must survive in the regression test?',
  ],
  [
    'spotify-reconciliation-example',
    'Wie viele echte Wiederholungen bleiben im Regressionstest erhalten?',
  ],
  [
    'hearthcoil-contribution',
    'From how many angles did he film those movements?',
  ],
  [
    'hearthcoil-contribution',
    'Aus wie vielen Blickwinkeln hat er sie gefilmt?',
  ],
  ['cv-projects', 'How many projects does the CV list?'],
  ['cv-projects', 'Wie viele Projekte listet der Lebenslauf?'],
  ['hearthcoil-game', 'How many players can play Hearthcoil?'],
  ['hearthcoil-game', 'Wie viele Spieler können Hearthcoil spielen?'],
  ['about.cats', 'How many cats does Timo have?'],
  ['about.cats', 'Wie viele Katzen hat Timo?'],
  [
    'tutto-online-compatibility',
    'How many integration tests did the new client pass?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Integrationstests bestand der neue Client?',
  ],
  ...CONDITION_CONTROLS,
  ['hearthcoil-game', 'How many players can play Hearthcoil co-op?'],
  [
    'hearthcoil-game',
    'Wie viele Spieler können Hearthcoil zusammen auf der Couch spielen?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tests wurden auf dem Tutto-Server bestanden?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with a warm cache in the offline benchmark?',
  ],
  [
    'spotify-compare-performance',
    'How much faster is the SpotifyTracker compare benchmark with caching?',
  ],
  [
    'spotify-compare-performance',
    'Wie viel schneller ist der Vergleichsansicht Benchmark mit Caching?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with an old server and a new client?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit dem alten Server und dem neuen Client?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed when the client was new and the server was old?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden, als der Client neu und der Server alt war?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed with a client that is new and a server that is old?',
  ],
  [
    'tutto-online-compatibility',
    'How many Tutto integration tests passed against the old server for clients that are new?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden gegen den alten Server für Clients, die neu sind?',
  ],
  [
    'tutto-online-compatibility',
    'Although it is an alternative setup, how many Tutto integration tests passed for the client and server?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden für Client und Server, obwohl es eine Alternative ist?',
  ],
  [
    'tutto-online-compatibility',
    'Wie viele Tutto-Integrationstests bestanden mit dem alternativen Client und Server?',
  ],
] as const;

describe('a number binds to the thing counted', () => {
  it.each(UNBOUND)('%s does not cover "%s"', (id, question) => {
    expect(coversRequest(question, [id])).toBe(false);
  });

  it.each(BOUND)('%s covers "%s"', (id, question) => {
    expect(coversRequest(question, [id])).toBe(true);
  });

  it.each([
    ['early-stadler', 'In which years did Timo intern at Stadler?'],
    ['early-stadler', 'In welchen Jahren war Timo Praktikant bei Stadler?'],
    ['early-stadler', 'When did Timo work at Stadler as an intern?'],
  ])('%s documents the dates asked in "%s"', (id, question) => {
    expect(coversRequest(question, [id])).toBe(true);
  });

  it('never lets a year, version or ratio answer a count', () => {
    const years = { id: 'x', answer: { en: 'In 2011.', de: 'Im Jahr 2011.' } };
    expect(
      statesRequestedAmount('how many years', ['x'], [years] as never),
    ).toBe(false);
  });

  it('is not complete when two cited facts count the same noun differently', () => {
    const catalogue = [
      {
        id: 'a',
        amounts: [{ count: 2, unit: ['cat', 'cats'], metric: 'cats-owned' }],
      },
      {
        id: 'b',
        amounts: [{ count: 3, unit: ['cat', 'cats'], metric: 'cats-owned' }],
      },
    ];
    expect(
      statesRequestedAmount('how many cats', ['a', 'b'], catalogue as never),
    ).toBe(false);
    expect(
      statesRequestedAmount('how many cats', ['a'], catalogue as never),
    ).toBe(true);
  });

  it('needs the metric as well as the unit', () => {
    const catalogue = [
      {
        id: 'g',
        amounts: [
          {
            count: [1, 4],
            unit: ['player', 'players'],
            metric: 'local-capacity',
          },
        ],
      },
      {
        id: 't',
        amounts: [
          { count: 7, unit: ['test', 'tests'], metric: 'tests-passed' },
        ],
      },
    ] as never;
    const states = (q: string, id: string) =>
      statesRequestedAmount(normalize(q), [id], catalogue);
    expect(states('how many players can play together', 'g')).toBe(true);
    expect(states('how many active players are there', 'g')).toBe(false);
    expect(states('how many players bought it', 'g')).toBe(false);
    expect(states('how many players are there', 'g')).toBe(false);
    expect(states('how many tests passed', 't')).toBe(true);
    expect(states('how many tests failed', 't')).toBe(false);
    expect(states('how many tests passed and failed', 't')).toBe(false);
    expect(states('how many tests are there', 't')).toBe(false);
  });

  it('prices need an amount in a price unit', () => {
    const catalogue = [
      {
        id: 'p',
        amounts: [
          {
            count: 9,
            unit: ['euro', 'price', 'preis'],
            metric: 'cats-owned',
          },
        ],
      },
      {
        id: 'q',
        amounts: [{ count: 9, unit: ['cats'], metric: 'cats-owned' }],
      },
    ];
    expect(
      statesRequestedAmount('how much does it cost', ['p'], catalogue as never),
    ).toBe(true);
    expect(
      statesRequestedAmount(
        'wie hoch ist der preis',
        ['p'],
        catalogue as never,
      ),
    ).toBe(true);
    expect(
      statesRequestedAmount('how much does it cost', ['q'], catalogue as never),
    ).toBe(false);
  });
});

/** How the reviewed answers spell a count out, in both languages. */
const SPELLED: Record<number, string> = {
  1: 'one|ein',
  2: 'two|zwei',
  3: 'three|drei',
  4: 'four|vier',
  7: 'seven|sieben',
};

describe('every reviewed amount is well formed', () => {
  const withAmounts = facts.filter(({ amounts }) => amounts);

  it('has amounts on facts that state a count', () => {
    expect(withAmounts.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        'spotify-reconciliation-example',
        'hearthcoil-contribution',
        'cv-projects',
        'about.cats',
      ]),
    );
  });

  it.each(withAmounts.map((fact) => [fact.id, fact] as const))(
    '%s has a number and a lowercase unit',
    (_id, fact) => {
      for (const { count, unit, metric } of fact.amounts!) {
        expect(METRIC_IDS).toContain(metric);
        const numbers = Array.isArray(count) ? count : [count];
        expect(numbers.length).toBeGreaterThan(0);
        expect(numbers.every(Number.isFinite)).toBe(true);
        expect(unit.length).toBeGreaterThan(0);
        expect(unit.every((word) => word === normalize(word))).toBe(true);
      }
    },
  );

  it('records the experiment conditions of the two benchmarked facts', () => {
    const conditions = (id: string) =>
      facts
        .find((fact) => fact.id === id)!
        .amounts!.map((amount) => amount.conditions);
    expect(conditions('tutto-online-compatibility')).toEqual([
      { client: 'new', server: 'old' },
    ]);
    expect(conditions('spotify-compare-performance')).toEqual([
      { cache: 'warm', environment: 'benchmark' },
      { cache: 'warm', environment: 'benchmark' },
    ]);
  });

  it.each(withAmounts.map((fact) => [fact.id, fact] as const))(
    '%s only records conditions of the closed set',
    (_id, fact) => {
      for (const { conditions = {} } of fact.amounts!) {
        for (const [key, value] of Object.entries(conditions)) {
          expect(Object.keys(CONDITIONS)).toContain(key);
          expect(Object.keys(CONDITIONS[key as ConditionKey])).toContain(value);
        }
      }
    },
  );

  it.each(withAmounts.map((fact) => [fact.id, fact] as const))(
    '%s states each reviewed count in its answers',
    (_id, fact) => {
      for (const { count } of fact.amounts!) {
        const numbers = Array.isArray(count) ? count : [count];
        for (const locale of ['en', 'de'] as const) {
          const text = normalize(fact.answer[locale]);
          expect(
            numbers.some((number) =>
              new RegExp(
                `\\b(?:${number}|${SPELLED[number] ?? number})\\b`,
              ).test(text),
            ),
          ).toBe(true);
        }
      }
    },
  );
});

let gateway: Server | undefined;
let port = 0;

async function open(options: Parameters<typeof createGateway>[0]) {
  gateway = createGateway(options);
  await new Promise<void>((resolve) =>
    gateway!.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  port = address.port;
}

function ask(body: object) {
  return new Promise<{
    status: number;
    body: { claims: { id: string }[]; status?: string };
  }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/ask',
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4511',
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          'X-Forwarded-For': '127.0.0.1',
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk) => (text += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }),
        );
      },
    ).on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

afterEach(async () => {
  if (gateway)
    await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  gateway = undefined;
});

/** Selects the Tutto multiplayer fact whenever it is offered. */
const pickModes = async (_q: string, _l: string, candidates: typeof facts) => {
  const slot = candidates.findIndex((fact) => fact.id === 'tutto-modes');
  return slot < 0
    ? { status: 'unknown', slots: [] }
    : { status: 'answer', slots: [slot + 1] };
};

const TUTTO_TURN = {
  en: {
    question: 'Does Tutto have multiplayer modes?',
    answer: facts.find(({ id }) => id === 'tutto-modes')!.answer.en,
    claimIds: ['tutto-modes'],
  },
  de: {
    question: 'Hat Tutto Mehrspielermodi?',
    answer: facts.find(({ id }) => id === 'tutto-modes')!.answer.de,
    claimIds: ['tutto-modes'],
  },
} as const;

describe('through the gateway', () => {
  it.each(ages)(
    '%s is partial with the modes kept',
    async (question, locale) => {
      await open({ select: pickModes });
      const { status, body } = await ask({ locale, question, history: [] });
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each(plain)('%s stays answered', async (question, locale) => {
    await open({ select: pickModes });
    const { body } = await ask({ locale, question, history: [] });
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
  });

  it.each([
    ['en', 'How many people can play it?'],
    ['en', 'Could a 7-year-old play it?'],
    ['de', 'Wie viele Leute können es spielen?'],
    ['de', 'Kann ein Siebenjähriger es spielen?'],
  ] as const)(
    '%s: "%s" after a Tutto turn keeps the fact as partial',
    async (locale, question) => {
      await open({ select: pickModes });
      const { body } = await ask({
        locale,
        question,
        history: [TUTTO_TURN[locale]],
      });
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each([
    ['en', 'How many people can play it?'],
    ['de', 'Wie viele Leute können es spielen?'],
  ] as const)(
    '%s: orphan "%s" without a subject abstains',
    async (locale, question) => {
      await open({ select: pickModes });
      const { body } = await ask({ locale, question, history: [] });
      expect(body.status).not.toBe('answer');
      expect(body.claims.map(({ id }) => id)).not.toContain('tutto-modes');
    },
  );
});

/** Selects the given fact whenever it is offered. */
const pickFact =
  (id: string) => async (_q: string, _l: string, candidates: typeof facts) => {
    const slot = candidates.findIndex((fact) => fact.id === id);
    return slot < 0
      ? { status: 'unknown', slots: [] }
      : { status: 'answer', slots: [slot + 1] };
  };

const STADLER_TURN = {
  en: {
    question: 'What did Timo do at Stadler in 2011?',
    answer: facts.find(({ id }) => id === 'early-stadler')!.answer.en,
    claimIds: ['early-stadler'],
  },
  de: {
    question: 'Was machte Timo 2011 bei Stadler?',
    answer: facts.find(({ id }) => id === 'early-stadler')!.answer.de,
    claimIds: ['early-stadler'],
  },
} as const;

describe('a number binds to the thing counted, through the gateway', () => {
  it.each([
    ['en', 'early-stadler', 'How many reports did Timo write at Stadler?'],
    [
      'de',
      'early-stadler',
      'Wie viele Berichte hat Timo bei Stadler geschrieben?',
    ],
    [
      'en',
      'hearthcoil-contribution',
      'How many combat movements did Timo film for Hearthcoil?',
    ],
  ] as const)(
    '%s: "%s" %s is partial, never complete',
    async (locale, id, question) => {
      await open({ select: pickFact(id) });
      const { body } = await ask({ locale, question, history: [] });
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain(id);
    },
  );

  it.each([
    ['en', 'hearthcoil-game', 'How many active players does Hearthcoil have?'],
    ['de', 'hearthcoil-game', 'Wie viele Spieler haben Hearthcoil gekauft?'],
    [
      'en',
      'tutto-online-compatibility',
      'How many tests failed on the Tutto server?',
    ],
    [
      'de',
      'tutto-online-compatibility',
      'Wie viele Tests sind auf dem Tutto-Server fehlgeschlagen?',
    ],
  ] as const)(
    '%s: "%s" %s keeps the fact but is partial, never complete',
    async (locale, id, question) => {
      await open({ select: pickFact(id) });
      const { body } = await ask({ locale, question, history: [] });
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain(id);
    },
  );

  it.each(
    [...CONDITION_NEGATIVES, ...METRIC_COMPOUNDS].map(
      ([id, question]) =>
        [isGerman(question) ? 'de' : 'en', id, question] as const,
    ),
  )('%s: %s "%s" keeps the fact as partial', async (locale, id, question) => {
    await open({ select: pickFact(id) });
    const { body } = await ask({ locale, question, history: [] });
    expect(body.status).toBe('partial');
    expect(body.claims.map(({ id }) => id)).toContain(id);
  });

  it.each(
    CONDITION_CONTROLS.map(
      ([id, question]) =>
        [isGerman(question) ? 'de' : 'en', id, question] as const,
    ),
  )(
    '%s: %s "%s" is answered under its recorded conditions',
    async (locale, id, question) => {
      await open({ select: pickFact(id) });
      const { body } = await ask({ locale, question, history: [] });
      expect(body.status).toBe('answer');
      expect(body.claims.map(({ id }) => id)).toContain(id);
    },
  );

  it.each([
    ['en', 'How many reports did he write there?'],
    ['de', 'Wie viele Berichte hat er dort geschrieben?'],
  ] as const)(
    '%s: follow-up "%s" after a valid Stadler turn is partial',
    async (locale, question) => {
      await open({ select: pickFact('early-stadler') });
      const { body } = await ask({
        locale,
        question,
        history: [STADLER_TURN[locale]],
      });
      expect(body.status).not.toBe('answer');
    },
  );

  it.each([
    [
      'en',
      'hearthcoil-contribution',
      'From how many angles did Timo film his attack movements for Hearthcoil?',
    ],
    [
      'de',
      'hearthcoil-contribution',
      'Aus wie vielen Blickwinkeln hat Timo die Angriffe als Animationsreferenz für Hearthcoil gefilmt?',
    ],
    [
      'en',
      'spotify-reconciliation-example',
      'How many real repeat listens must survive in the SpotifyTracker regression test when the API resends the history?',
    ],
    [
      'de',
      'spotify-reconciliation-example',
      'Wie viele echte Wiederholungen bleiben im SpotifyTracker-Regressionstest erhalten, wenn die API den Verlauf erneut sendet?',
    ],
    ['en', 'hearthcoil-game', 'How many players can play Hearthcoil together?'],
    [
      'de',
      'hearthcoil-game',
      'Wie viele Spieler können Hearthcoil gleichzeitig spielen?',
    ],
    [
      'en',
      'tutto-online-compatibility',
      'How many compatibility tests passed on the Tutto server?',
    ],
    [
      'de',
      'tutto-online-compatibility',
      'Wie viele Tests hat der Tutto-Server bestanden?',
    ],
  ] as const)('%s: "%s" %s is answered', async (locale, id, question) => {
    await open({ select: pickFact(id) });
    const { body } = await ask({ locale, question, history: [] });
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id }) => id)).toContain(id);
  });
});

describe('a quantity the facts document stays answered', () => {
  it('answers the internship dates, not a count of years', () => {
    expect(
      coversRequest('When did Timo intern at Stadler?', ['early-stadler']),
    ).toBe(true);
  });
});

/** The browser's page index: a Tutto page that states neither an age nor a count. */
const PAGE: Record<Locale, string> = {
  en: '<main><h1>Tutto</h1><p>Timo built Tutto for local play and synchronised online rooms, with physical or digital dice.</p></main>',
  de: '<main><h1>Tutto</h1><p>Timo entwickelte Tutto für lokales Spiel und synchronisierte Online-Spielräume, mit echten oder digitalen Würfeln.</p></main>',
};
const index = (locale: Locale) =>
  parseSiteContent(
    { locale, pages: [extractPage(PAGE[locale], '/projects/tutto/')] },
    locale,
  )!;

describe('browser index mode', () => {
  it.each(ages)(
    '%s never answers from the multiplayer page alone',
    (question, locale) => {
      const result = findSiteContent(question, index(locale));
      expect(result?.status).not.toBe('answer');
    },
  );

  it.each([
    ['How many people can play Tutto?', 'en'],
    ['Wie viele Leute können Tutto spielen?', 'de'],
  ] as const)('%s never answers without a number', (question, locale) => {
    const result = findSiteContent(question, index(locale));
    expect(result?.status).not.toBe('answer');
  });

  it.each([
    ['Does Tutto have online rooms?', 'en'],
    ['Hat Tutto Online-Spielräume?', 'de'],
  ] as const)('%s stays answered', (question, locale) => {
    expect(findSiteContent(question, index(locale))?.status).toBe('answer');
  });
});

/** Pages whose paragraphs hold numbers that do or do not count the noun asked for. */
const COUNT_PAGES: Record<Locale, Record<string, string>> = {
  en: {
    '/about/':
      '<main><h1>About Timo</h1><p>During summer internships at Stadler in 2011 and 2013, Timo prepared technical specifications, reports and calculations.</p><p>Timo has three cats.</p></main>',
    '/projects/hearthcoil/':
      '<main><h1>Hearthcoil</h1><p>Timo filmed his attack movements from two angles as animation reference for Hearthcoil.</p><p>Up to four players can play Hearthcoil at once on the couch.</p></main>',
    '/projects/tutto/':
      '<main><h1>Tutto</h1><p>The Tutto server passed all 7 compatibility tests.</p></main>',
    '/projects/spotifytracker/':
      '<main><h1>SpotifyTracker</h1><p>SpotifyTracker received release 1.6.11 in 2024 with a faster import.</p></main>',
  },
  de: {
    '/about/':
      '<main><h1>Über Timo</h1><p>Bei Sommerpraktika bei Stadler in den Jahren 2011 und 2013 erstellte Timo technische Spezifikationen, Berichte und Berechnungen.</p><p>Timo hat 3 Katzen.</p></main>',
    '/projects/hearthcoil/':
      '<main><h1>Hearthcoil</h1><p>Timo hat seine Angriffsbewegungen aus zwei Blickwinkeln als Animationsreferenz für Hearthcoil gefilmt.</p><p>Bis zu vier Spieler können Hearthcoil gleichzeitig auf der Couch spielen.</p></main>',
    '/projects/tutto/':
      '<main><h1>Tutto</h1><p>Der Tutto-Server hat alle 7 Kompatibilitätstests bestanden.</p></main>',
    '/projects/spotifytracker/':
      '<main><h1>SpotifyTracker</h1><p>SpotifyTracker erhielt 2024 die Version 1.6.11 mit einem schnelleren Import.</p></main>',
  },
};
const countIndex = (locale: Locale) =>
  parseSiteContent(
    {
      locale,
      pages: Object.entries(COUNT_PAGES[locale]).map(([href, html]) =>
        extractPage(html, href),
      ),
    },
    locale,
  )!;

describe('browser index mode binds a number to the thing counted', () => {
  it.each([
    ['How many reports did Timo write at Stadler?', 'en'],
    ['Wie viele Berichte hat Timo bei Stadler geschrieben?', 'de'],
    ['How many combat movements did Timo film for Hearthcoil?', 'en'],
    ['Wie viele Kampfbewegungen hat Timo für Hearthcoil gefilmt?', 'de'],
    ['How many versions did SpotifyTracker release?', 'en'],
    ['Wie viele Versionen hat SpotifyTracker veröffentlicht?', 'de'],
    ['How many?', 'en'],
    ['How many active players does Hearthcoil have?', 'en'],
    ['Wie viele aktive Spieler hat Hearthcoil?', 'de'],
    ['How many players bought Hearthcoil?', 'en'],
    ['Wie viele Spieler haben Hearthcoil gekauft?', 'de'],
    ['How many players does Hearthcoil have?', 'en'],
    ['Wie viele Spieler hat Hearthcoil?', 'de'],
    ['How many online players can play Hearthcoil together?', 'en'],
    ['Wie viele Tests hat der Tutto-Server nicht bestanden?', 'de'],
    ['How many tests did not pass on the Tutto server?', 'en'],
    ['How many tests failed on the Tutto server?', 'en'],
    ['Wie viele Tests sind auf dem Tutto-Server fehlgeschlagen?', 'de'],
  ] as const)(
    '%s never answers from an unrelated number',
    (question, locale) => {
      expect(findSiteContent(question, countIndex(locale))?.status).not.toBe(
        'answer',
      );
    },
  );

  it.each([
    ['How many cats does Timo have?', 'en'],
    ['Wie viele Katzen hat Timo?', 'de'],
    [
      'How many angles did Timo use for his attack movements for Hearthcoil?',
      'en',
    ],
    [
      'Aus wie vielen Blickwinkeln hat Timo die Angriffsbewegungen für Hearthcoil gefilmt?',
      'de',
    ],
    ['How many players can play Hearthcoil at once?', 'en'],
    ['Wie viele Spieler können Hearthcoil gleichzeitig spielen?', 'de'],
    ['How many compatibility tests passed on the Tutto server?', 'en'],
    ['Wie viele Kompatibilitätstests hat der Tutto-Server bestanden?', 'de'],
  ] as const)('%s answers from a bound count', (question, locale) => {
    expect(findSiteContent(question, countIndex(locale))?.status).toBe(
      'answer',
    );
  });
});

describe('textBindsCount', () => {
  const binds = (question: string, text: string) =>
    textBindsCount(normalize(question), text);

  it.each([
    ['How many tests did not pass?', 'Seven tests passed.', false],
    ['How many tests did not pass?', 'Seven tests did not pass.', true],
    [
      'How many tests did not pass?',
      '7 tests passed and 2 tests failed.',
      true,
    ],
    ['How many tests passed?', '7 tests did not pass.', false],
    ['How many tests did not fail?', '7 tests passed.', true],
    [
      'Wie viele Tests wurden nicht bestanden?',
      'Alle 7 Tests bestanden.',
      false,
    ],
    [
      'Wie viele Tests wurden nicht bestanden?',
      '2 Tests wurden nicht bestanden.',
      true,
    ],
    [
      'How many online players?',
      'Up to 4 players can play at once on the couch.',
      false,
    ],
    [
      'How many players does it have?',
      'Up to 4 players can play at once on the couch.',
      false,
    ],
    [
      'Wie viele Spieler hat es?',
      'Bis zu 4 Spieler spielen gleichzeitig auf der Couch.',
      false,
    ],
    [
      'How many players can play on the couch?',
      'Up to 4 players can play at once on the couch.',
      true,
    ],
    [
      'How many players can play online?',
      'Up to 4 players can play online.',
      true,
    ],
    [
      'How many integration tests passed for Tutto network protocol?',
      'The new client passed seven integration tests over the network protocol.',
      true,
    ],
    [
      'Wie viele Integrationstests hat das Netzwerkprotokoll bestanden?',
      'Der neue Client bestand sieben Integrationstests über das Netzwerkprotokoll.',
      true,
    ],
    [
      'How many online players does the network protocol allow?',
      'The new client passed seven integration tests over the network protocol.',
      false,
    ],
    [
      'How many integration tests did the old client pass against the new server?',
      'The new client passed seven integration tests against the old server.',
      false,
    ],
    [
      'How many integration tests did the new client pass against the old server?',
      'The new client passed seven integration tests against the old server.',
      true,
    ],
    [
      'How many integration tests passed?',
      'The new client passed seven integration tests against the old server.',
      true,
    ],
    [
      'Wie viele Integrationstests bestand der alte Client gegen den neuen Server?',
      'Der neue Client bestand sieben Integrationstests gegen den alten Server.',
      false,
    ],
    [
      'Wie viele Integrationstests bestand der neue Client gegen den alten Server?',
      'Der neue Client bestand sieben Integrationstests gegen den alten Server.',
      true,
    ],
    [
      'How much faster is it with a cold cache?',
      'A warm benchmark was 31 percent faster.',
      false,
    ],
    [
      'How much faster is it with a warm cache?',
      'A warm benchmark was 31 percent faster.',
      true,
    ],
    ['How much faster is it?', 'A warm benchmark was 31 percent faster.', true],
    [
      'Wie viel schneller ist es bei kaltem Cache?',
      'Im warmen Benchmark war es 31 Prozent schneller.',
      false,
    ],
    [
      'Wie viel schneller ist es bei warmem Cache?',
      'Im warmen Benchmark war es 31 Prozent schneller.',
      true,
    ],
    [
      'How much faster is it with a warm and a cold cache?',
      'A warm benchmark was 31 percent faster.',
      false,
    ],
    [
      'Wie viel schneller ist es bei warmem und kaltem Cache?',
      'Im warmen Benchmark war es 31 Prozent schneller.',
      false,
    ],
    [
      'How much faster is it with the cache disabled?',
      'A warm benchmark was 31 percent faster.',
      false,
    ],
    [
      'How much faster is it in production?',
      'A warm benchmark was 31 percent faster.',
      false,
    ],
    ['How many tests passed or were skipped?', 'Seven tests passed.', false],
    [
      'Wie viele Tests wurden bestanden oder übersprungen?',
      'Sieben Tests bestanden.',
      false,
    ],
    ['How many tests were skipped?', 'Two tests were skipped.', true],
    ['How many tests passed?', 'Seven tests passed.', true],
    [
      'How many players can play against one another?',
      'Up to 4 players can play at once on the couch.',
      false,
    ],
    [
      'Wie viele Spieler können gegeneinander spielen?',
      'Bis zu 4 Spieler spielen gleichzeitig auf der Couch.',
      false,
    ],
  ])('"%s" in "%s" is bound: %s', (question, text, expected) => {
    expect(binds(question, text)).toBe(expected);
  });

  it.each([
    ['How many angles?', 'Filmed from two angles.'],
    ['How many cats?', 'Timo has 3 cats.'],
    ['Wie viele Katzen?', 'Timo hat drei Katzen.'],
    ['How many repeat plays?', 'It keeps three genuine repeat plays.'],
    ['Wie viele Wiederholungen?', 'Es bleiben drei echte Wiederholungen.'],
  ])('"%s" is bound in "%s"', (question, text) => {
    expect(binds(question, text)).toBe(true);
  });

  it.each([
    ['How many reports?', 'Interns in 2011 and 2013 wrote reports.'],
    ['How many versions?', 'Release 1.6.11 shipped.'],
    ['How many reports?', 'In 2011 reports were written.'],
    ['How many cats?', 'One cat sat on a mat.'],
    ['How many angles?', 'Two angles and three angles.'],
    ['How many angles?', 'It was 31 percent faster, from many angles.'],
    ['How many?', 'Timo has three cats.'],
    ['Wie viele?', 'Timo hat drei Katzen.'],
    [
      'How many cats?',
      'Three people fed the cats today across far too many rooms.',
    ],
  ])('"%s" is not bound in "%s"', (question, text) => {
    expect(binds(question, text)).toBe(false);
  });

  it('accepts a measure in a label row for how much', () => {
    expect(binds('How much RAM?', 'Memory 32 GB DDR5')).toBe(true);
    expect(binds('How many cats?', 'Memory 32 GB DDR5')).toBe(false);
    expect(binds('How much RAM?', 'Memory 32 GB and 2 TB')).toBe(false);
  });

  it.each([
    ['How many tests passed?', 'Seven tests passed and 2 tests failed.', true],
    ['How many tests failed?', 'Seven tests passed and 2 tests failed.', true],
    ['How many tests failed?', 'Seven tests passed.', false],
    ['How many tests passed?', 'Two tests failed.', false],
    ['How many tests failed?', 'It ran 7 tests.', false],
    ['How many active players?', 'It has 4 players at once.', false],
    ['How many players can play together?', 'Up to 4 players at once.', true],
    ['How many players bought it?', 'Up to 4 players at once.', false],
    ['How many cats?', 'Timo has three cats.', true],
    ['Wie viele Tests sind fehlgeschlagen?', 'Alle 7 Tests bestanden.', false],
    ['Wie viele Tests bestanden?', 'Alle 7 Tests bestanden.', true],
  ])('"%s" in "%s" is bound: %s', (question, text, expected) => {
    expect(binds(question, text)).toBe(expected);
  });

  it('accepts the same count stated twice', () => {
    expect(binds('How many cats?', 'Three cats: yes, 3 cats.')).toBe(true);
  });

  it('binds a price to a price unit', () => {
    expect(binds('How much does it cost?', 'It costs 5 euro.')).toBe(true);
    expect(binds('How much does it cost?', 'It has 5 cats.')).toBe(false);
  });
});
