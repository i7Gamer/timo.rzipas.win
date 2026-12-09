import { describe, expect, it } from 'vitest';
import { extractPage } from '../../../scripts/ask-content';
import { prepareQuestion } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import { asksDetail } from './recorded-details';
import {
  namesEvent,
  namesNoEvent,
  supportsRequest,
} from './requested-attribute';
import { approvedAnswer, reviewedCompoundClauses } from './reviewed-questions';
import { findSiteContent, parseSiteContent } from './site-content';

const COMPARE = 'spotify-compare-performance';
const WEBSITE = 'portfolio-website-architecture';
const THESIS_TITLE = 'bachelor-title';
const COILWATCH = 'coilwatch-push-notifications';

/** Whether the gateway answers fully from a reviewed route, with no model. */
function instantAnswer(question: string, locale: Locale) {
  const { fallback, candidates } = prepareQuestion(question, locale);
  return fallback.status === 'answer' && candidates.length === 0;
}

// Each names a reviewed route's subject but asks for an attribute its fact
// does not record.
const unsupported = [
  [
    'What statistical test was used for the SpotifyTracker Compare view benchmark?',
    'en',
  ],
  [
    'Welcher statistische Test wurde für den Benchmark der SpotifyTracker-Vergleichsansicht verwendet?',
    'de',
  ],
  ['How much does hosting this website cost?', 'en'],
  ['Was kostet es, diese Website zu hosten?', 'de'],
  ['What is the title of the introduction of Timo’s bachelor thesis?', 'en'],
  ['What was the title of the appendix in Timo’s bachelor thesis?', 'en'],
  ['Wie lautet der Titel der Einleitung von Timos Bachelorarbeit?', 'de'],
  ['Wie lautete der Titel des Anhangs der Bachelorarbeit?', 'de'],
  // A yes/no question whose qualifier the fact never mentions.
  ['Does this website support multi-region hosting?', 'en'],
  ['Unterstützt diese Website Hosting in mehreren Regionen?', 'de'],
  ['Does the SpotifyTracker Compare view benchmark run on an iPhone?', 'en'],
  [
    'Lief der Benchmark für die SpotifyTracker-Vergleichsansicht auf einem iPhone?',
    'de',
  ],
  // A stated number is not the requested amount, and a matched subject is
  // not the requested relation.
  [
    'How many benchmark runs were done for SpotifyTracker’s Compare view?',
    'en',
  ],
  [
    'Wie viele Benchmark-Durchläufe gab es für die SpotifyTracker-Vergleichsansicht?',
    'de',
  ],
  ['How much did the SpotifyTracker Compare view benchmark cost?', 'en'],
  ['Was kostete der Benchmark der SpotifyTracker-Vergleichsansicht?', 'de'],
  [
    'How were statistical errors estimated for the SpotifyTracker Compare view benchmark?',
    'en',
  ],
  [
    'Wie wurden statistische Fehler beim Benchmark der SpotifyTracker-Vergleichsansicht geschätzt?',
    'de',
  ],
  [
    'How were Coilwatch push notifications encrypted once they were enabled?',
    'en',
  ],
  [
    'Wie wurden die Coilwatch-Push-Nachrichten verschlüsselt, nachdem sie aktiviert waren?',
    'de',
  ],
] as const;

const supported = [
  [
    'How much faster is SpotifyTracker’s Compare view when sorting?',
    'en',
    COMPARE,
  ],
  [
    'Wie viel schneller ist die SpotifyTracker-Vergleichsansicht beim Sortieren?',
    'de',
    COMPARE,
  ],
  ['How is this website hosted?', 'en', WEBSITE],
  ['Wie wird diese Website gehostet?', 'de', WEBSITE],
  ['What was the title of Timo’s bachelor thesis?', 'en', THESIS_TITLE],
  ['Wie lautete der Titel von Timos Bachelorarbeit?', 'de', THESIS_TITLE],
  ['How was this website built?', 'en', WEBSITE],
  ['Wie wurde diese Website gebaut?', 'de', WEBSITE],
  [
    'How did Timo get push notifications working in Coilwatch?',
    'en',
    COILWATCH,
  ],
  [
    'Wie hat Timo die Push-Nachrichten in Coilwatch aktiviert?',
    'de',
    COILWATCH,
  ],
] as const;

describe('instant answers need support for the requested attribute', () => {
  it.each(unsupported)(
    'leaves %j to inference instead of a reviewed route',
    (question, locale) => {
      expect(approvedAnswer(normalize(question), question)).toBeUndefined();
      expect(instantAnswer(question, locale)).toBe(false);
    },
  );

  it.each(supported)(
    'keeps the reviewed route for %j',
    (question, locale, id) => {
      expect(approvedAnswer(normalize(question), question)?.ids).toEqual([id]);
      expect(instantAnswer(question, locale)).toBe(true);
    },
  );
});

/** A compiled public index, as the browser loads it during an outage. */
const outageIndex = (locale: Locale) =>
  parseSiteContent(
    {
      locale,
      pages: [
        extractPage(
          '<main><h1>This Website</h1><p>Astro, hosted at home.</p></main>',
          '/projects/this-website/',
        ),
        extractPage(
          '<main><h1>SpotifyTracker</h1><p>Compare view benchmark.</p></main>',
          '/projects/spotify-stats-tracker/',
        ),
        extractPage(
          '<main><h1>Hearthcoil</h1><p>Coilwatch push notifications.</p></main>',
          '/projects/hearthcoil/',
        ),
      ],
    },
    locale,
  )!;

describe('outage fallback', () => {
  it.each(unsupported)('gives no full answer to %j', (question, locale) => {
    for (const kind of ['overview', 'related'] as const)
      expect(
        findSiteContent(question, outageIndex(locale), kind)?.status,
      ).not.toBe('answer');
  });

  it.each(supported)('still answers %j', (question, locale) => {
    expect(
      findSiteContent(question, outageIndex(locale), 'overview')?.status,
    ).toBe('answer');
  });
});

describe('compound questions', () => {
  it.each([
    'How is this website hosted, and how much does hosting this website cost?',
    'Wie wird diese Website gehostet, und was kostet es, diese Website zu hosten?',
  ])('marks the unsupported part of %j missing', (question) => {
    const [hosting, cost] = reviewedCompoundClauses(
      [
        question.split(/, (?:and|und) /)[0],
        question.split(/, (?:and|und) /)[1],
      ],
      normalize(question),
    );
    expect(hosting.reviewed.ids).toEqual([WEBSITE]);
    expect(cost.reviewed).toEqual({ ids: [], missing: 'additional-question' });
  });
});

describe('supportsRequest', () => {
  it('needs a stated number for an amount', () => {
    expect(supportsRequest('how much faster is it', [COMPARE])).toBe(true);
    expect(supportsRequest('how much does it cost', [WEBSITE])).toBe(false);
  });

  it('accepts a question that names no requested noun', () => {
    expect(supportsRequest('how is this website hosted', [WEBSITE])).toBe(true);
  });

  it('skips articles and qualifiers before the noun', () => {
    expect(
      supportsRequest('what is the exact official title', [THESIS_TITLE]),
    ).toBe(true);
    expect(
      supportsRequest('wie lautete der genaue titel', [THESIS_TITLE]),
    ).toBe(true);
  });

  it('follows the noun the requested noun belongs to', () => {
    expect(
      supportsRequest('what is the title of the appendix', [THESIS_TITLE]),
    ).toBe(false);
    expect(
      supportsRequest('wie lautet der titel des anhangs', [THESIS_TITLE]),
    ).toBe(false);
  });

  it('ends the phrase at a verb, pronoun or name', () => {
    expect(supportsRequest('what title did timo choose', [THESIS_TITLE])).toBe(
      true,
    );
  });

  it('reads at most two nouns per phrase', () => {
    // "appendix" is a third noun, so it is not part of the request.
    expect(supportsRequest('what benchmark faster appendix', [COMPARE])).toBe(
      true,
    );
  });

  it('accepts the nouns a route answers itself', () => {
    expect(supportsRequest('which language', [THESIS_TITLE])).toBe(false);
    expect(
      supportsRequest('which language', [THESIS_TITLE], ['language']),
    ).toBe(true);
  });

  it('needs the amount itself, not just any number', () => {
    expect(supportsRequest('how many runs were done', [COMPARE])).toBe(false);
    expect(supportsRequest('was kostete der benchmark', [COMPARE])).toBe(false);
  });

  it('checks every content word of a how question', () => {
    expect(supportsRequest('how were they encrypted', [COILWATCH])).toBe(false);
    expect(supportsRequest('how was it enabled', [COILWATCH])).toBe(true);
  });

  it('matches inflected and German participle forms', () => {
    expect(supportsRequest('wie wird sie gehostet', [WEBSITE])).toBe(true);
    expect(supportsRequest('how is it hosted', [WEBSITE])).toBe(true);
    expect(
      supportsRequest('wie viel schneller beim sortieren', [COMPARE]),
    ).toBe(true);
  });

  it('needs a long shared stem for a prefix match', () => {
    // "run" is too short to match a longer recorded word by prefix.
    expect(supportsRequest('how did it run', [COMPARE])).toBe(false);
  });

  it('accepts plural forms of recorded words', () => {
    expect(supportsRequest('what titles', [THESIS_TITLE])).toBe(true);
  });
});

const CARINI_DATES = 'carini-dates';

describe('namesEvent', () => {
  it.each([
    'when did the carini internship take place',
    'wann fand das carini praktikum statt',
  ])('accepts %j, whose event the dates name', (terms) => {
    expect(namesEvent(terms, [CARINI_DATES])).toBe(true);
  });

  it.each([
    'when was the document viewer deployed',
    'wann wurde die dokumentenansicht bereitgestellt',
  ])('rejects %j, an event the dates do not name', (terms) => {
    expect(namesEvent(terms, [CARINI_DATES])).toBe(false);
  });

  it.each(['when was that', 'wann war das'])(
    'accepts the referential %j',
    (terms) => {
      expect(namesEvent(terms, [CARINI_DATES])).toBe(true);
    },
  );
});

describe('asksDetail', () => {
  it('recognises a date question', () => {
    expect(asksDetail('when was that')).toBe(true);
    expect(asksDetail('wann war das')).toBe(true);
  });

  it('ignores a question without a detail kind', () => {
    expect(asksDetail('how is this website hosted')).toBe(false);
  });
});

describe('namesNoEvent', () => {
  it.each(['when was that', 'wann war das', 'when was this'])(
    'is true for the referential %j',
    (terms) => expect(namesNoEvent(terms)).toBe(true),
  );

  it.each(['when was it built', 'wann wurde das gebaut', 'where is it hosted'])(
    'is false for %j, which names an event',
    (terms) => expect(namesNoEvent(terms)).toBe(false),
  );
});
