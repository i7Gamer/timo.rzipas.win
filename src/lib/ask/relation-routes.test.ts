import { describe, expect, it, vi } from 'vitest';
import {
  askModel,
  prepareQuestion,
  type SelectFacts,
} from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { namesUnsupportedMeasure } from './requested-attribute';

const SIGNAL_MS = 1_000;
const COMPARE = 'spotify-compare-performance';
const WEBSITE = 'portfolio-website-architecture';
const fact = (id: string) => facts.find((entry) => entry.id === id)!;

async function gateway(question: string, locale: Locale, id: string) {
  const select: SelectFacts = vi.fn(async () => ({
    status: 'answer' as const,
    slots: [1],
  }));
  return askModel(
    select,
    question,
    locale,
    [fact(id)],
    AbortSignal.timeout(SIGNAL_MS),
  );
}

// A keyword shortcut establishes the relations it was reviewed for (hosting
// stack and location, benchmark method and timing). A clause that asks for
// another relation never completes from the subject match.
const unestablished = [
  ['Does the hosting for this website include backups?', 'en'],
  ['Does the hosting for this website retain backups for 90 days?', 'en'],
  ['Is this website hosted with automatic failover?', 'en'],
  ['Does the hosting of this website use a CDN?', 'en'],
  ['Enthält das Hosting dieser Website Backups?', 'de'],
  ['Bewahrt das Hosting dieser Website Backups 90 Tage lang auf?', 'de'],
  ['Wird diese Website mit automatischem Failover gehostet?', 'de'],
  [
    'Has the SpotifyTracker Compare view benchmark been independently verified?',
    'en',
  ],
  ['Was the SpotifyTracker Compare view benchmark peer reviewed?', 'en'],
  [
    'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'de',
  ],
  [
    'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht von Dritten geprüft?',
    'de',
  ],
] as const;

const established = [
  ['Is this website hosted on his own hardware?', 'en', WEBSITE],
  ['How is this website hosted?', 'en', WEBSITE],
  ['Is this website built with Astro?', 'en', WEBSITE],
  ['Wird diese Website auf seiner eigenen Hardware gehostet?', 'de', WEBSITE],
  ['Wie wird diese Website gehostet?', 'de', WEBSITE],
  ['Is the SpotifyTracker Compare view benchmark faster?', 'en', COMPARE],
  [
    'Why did the SpotifyTracker Compare view get faster in the benchmark?',
    'en',
    COMPARE,
  ],
  [
    'Wurde die SpotifyTracker-Vergleichsansicht im Benchmark schneller?',
    'de',
    COMPARE,
  ],
] as const;

describe('a shortcut answers only a relation it was reviewed for', () => {
  it.each(unestablished)(
    'no complete instant answer for %s',
    (question, locale) => {
      const { status, claims } = prepareQuestion(question, locale).fallback;
      expect(status === 'answer' ? claims.map(({ id }) => id) : []).toEqual([]);
    },
  );

  it.each(established)(
    'still answers %s from its fact',
    (question, locale, id) => {
      const { status, claims } = prepareQuestion(question, locale).fallback;
      expect(status).toBe('answer');
      expect(claims.map(({ id: claimed }) => claimed)).toEqual([id]);
    },
  );

  it.each(established)(
    'the gateway keeps %s complete',
    async (question, locale, id) => {
      const result = await gateway(question, locale, id);
      expect(result?.status).toBe('answer');
      expect(result?.claims.map(({ id: claimed }) => claimed)).toEqual([id]);
    },
  );
});

// One count has one meaning, however it is spelled.
const countSpellings = [
  'Was the SpotifyTracker Compare view benchmark repeated 100 times?',
  'Was the SpotifyTracker Compare view benchmark repeated a hundred times?',
  'Was the SpotifyTracker Compare view benchmark repeated one hundred times?',
  'Was the SpotifyTracker Compare view benchmark repeated hundred times?',
  'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht hundertmal wiederholt?',
  'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht 100 Mal wiederholt?',
  'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht einhundertmal wiederholt?',
];

describe('count spellings are one count', () => {
  it.each(countSpellings)('%s is an unsupported measure', (question) => {
    expect(namesUnsupportedMeasure(normalize(question), [COMPARE])).toBe(true);
    expect(prepareQuestion(question, 'en').fallback.status).not.toBe('answer');
  });

  it('a stated count is not a gap', () => {
    expect(
      namesUnsupportedMeasure(
        normalize('How many users did the benchmark use? three users'),
        [COMPARE],
      ),
    ).toBe(false);
  });
});

// Tutto's play modes: one capability route for the browser index and the
// gateway, answered from `tutto-modes`. It is a recall route only: other
// relations (technology, ranking) stay open.
const TUTTO = 'tutto-modes';
const tuttoOnline = [
  ['Does Tutto have an online mode?', 'en'],
  ['Does Tutto offer an online mode?', 'en'],
  ['Does Tutto support online play?', 'en'],
  ['Is there an online mode in Tutto?', 'en'],
  ['Bietet Tutto einen Online-Modus?', 'de'],
  ['Unterstützt Tutto einen Online-Modus?', 'de'],
  ['Hat Tutto einen Online-Modus?', 'de'],
  ['Gibt es bei Tutto einen Online-Modus?', 'de'],
] as const;

describe('Tutto online mode is answered from tutto-modes', () => {
  it.each(tuttoOnline)('index mode: %s', (question, locale) => {
    const { status, claims } = prepareQuestion(question, locale).fallback;
    expect(status).toBe('answer');
    expect(claims.map(({ id }) => id)).toEqual([TUTTO]);
  });

  it.each(tuttoOnline)('gateway: %s', async (question, locale) => {
    const result = await gateway(question, locale, TUTTO);
    expect(result?.status).toBe('answer');
    expect(result?.claims.map(({ id }) => id)).toEqual([TUTTO]);
  });

  it.each([
    ['Is the online mode of Tutto built with WebSockets?', 'en'],
    ['Does Tutto have a ranked online ladder?', 'en'],
    ['Does the Tutto online mode support voice chat?', 'en'],
    ['Hat Tutto einen Online-Modus mit Ranglisten?', 'de'],
    ['Does Hearthcoil have an online mode?', 'en'],
  ] as const)('no complete instant answer for %s', (question, locale) => {
    const { status, claims } = prepareQuestion(question, locale).fallback;
    expect(status === 'answer' ? claims.map(({ id }) => id) : []).not.toEqual([
      TUTTO,
    ]);
  });
});
