// One evidence rule on every route: after deterministic selection, after the
// model's selection and after the browser fallback, an ID stays only if it
// supports a requested clause, and "complete" needs every requested part.
import { describe, expect, it, vi } from 'vitest';
import { askModel, prepareQuestion } from '../../../services/ask/selection.ts';
import type { SelectFacts } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts } from './catalog';

const SIGNAL_MS = 1_000;
const SINGLE_CALL = 1;
type Verdict = 'answer' | 'partial' | 'unknown';

interface Case {
  name: string;
  /** The facts offered: the right one(s) and same-project distractors. */
  offered: string[];
  /** The only IDs that may survive. */
  survive: string[];
  complete: boolean;
  questions: Record<Locale, string[]>;
}

const CASES: Case[] = [
  {
    name: 'Tutto modes for subscribers',
    offered: ['tutto-modes', 'tutto-stack', 'tutto-coach'],
    survive: ['tutto-modes'],
    complete: false,
    questions: {
      en: [
        'What are the multiplayer modes in Tutto for subscribers?',
        'Which Tutto multiplayer modes are subscriber-only?',
      ],
      de: [
        'Welche Mehrspielermodi gibt es in Tutto für Abonnenten?',
        'Welche Tutto-Mehrspielermodi sind nur für Abonnenten?',
      ],
    },
  },
  {
    name: 'hosting with automatic failover',
    offered: ['portfolio-website-architecture', 'portfolio-spoken-languages'],
    survive: ['portfolio-website-architecture'],
    complete: false,
    questions: {
      en: [
        'Is this website hosted with automatic failover?',
        'Does the hosting of this website fail over automatically?',
      ],
      de: [
        'Wird diese Website mit automatischem Failover gehostet?',
        'Schaltet das Hosting dieser Website automatisch auf ein Ersatzsystem um?',
      ],
    },
  },
  {
    name: 'SpotifyTracker benchmark independently verified',
    offered: ['spotify-compare-performance', 'spotify-python'],
    survive: ['spotify-compare-performance'],
    complete: false,
    questions: {
      en: [
        'Was the SpotifyTracker benchmark independently verified?',
        'Did anyone outside confirm the SpotifyTracker benchmark results?',
      ],
      de: [
        'Wurde der SpotifyTracker-Benchmark unabhängig überprüft?',
        'Hat jemand Externes die Benchmark-Ergebnisse von SpotifyTracker bestätigt?',
      ],
    },
  },
  {
    name: 'what initially blocked Coilwatch push notifications',
    offered: ['coilwatch-push-notifications', 'coilwatch-mobile-dashboard'],
    survive: ['coilwatch-push-notifications'],
    complete: true,
    questions: {
      en: [
        'What initially blocked Coilwatch push notifications?',
        'What stopped Coilwatch notifications from working at the start?',
      ],
      de: [
        'Was hat die Push-Benachrichtigungen von Coilwatch anfangs blockiert?',
        'Was verhinderte anfangs die Benachrichtigungen von Coilwatch?',
      ],
    },
  },
  {
    name: 'compact list "after usability testing"',
    offered: ['coilwatch-mobile-dashboard', 'coilwatch-push-notifications'],
    survive: ['coilwatch-mobile-dashboard'],
    complete: false,
    questions: {
      en: [
        'Why did Timo choose a compact list in Coilwatch after usability testing?',
        'Why did Coilwatch switch to a compact list once users had tested it?',
      ],
      de: [
        'Warum hat Timo in Coilwatch nach Usability-Tests eine kompakte Liste gewählt?',
        'Weshalb wurde Coilwatch nach Nutzertests auf eine kompakte Liste umgestellt?',
      ],
    },
  },
  {
    name: 'yes/no or statement with an undocumented premise "after usability testing"',
    offered: ['coilwatch-mobile-dashboard', 'coilwatch-push-notifications'],
    survive: ['coilwatch-mobile-dashboard'],
    complete: false,
    questions: {
      en: [
        'Did Timo choose Coilwatch’s compact list after usability testing?',
        'Was Coilwatch moved to a compact list once users had tested it?',
        'Timo chose the compact list in Coilwatch after usability testing.',
      ],
      de: [
        'Wählte Timo die kompakte Liste in Coilwatch nach einem Usability-Test?',
        'Wurde Coilwatch nach Nutzertests auf eine kompakte Liste umgestellt?',
        'Timo hat die kompakte Liste in Coilwatch nach Usability-Tests gewählt.',
      ],
    },
  },
  {
    name: 'a cause that no fact records ("because of", "wegen")',
    offered: ['coilwatch-mobile-dashboard', 'coilwatch-push-notifications'],
    survive: ['coilwatch-mobile-dashboard'],
    complete: false,
    questions: {
      en: [
        'Did Timo pick a compact list for Coilwatch because of user feedback?',
        'Is the Coilwatch compact list there due to accessibility complaints?',
        'Timo chose the Coilwatch compact list because of customer interviews.',
      ],
      de: [
        'Hat Timo die kompakte Liste in Coilwatch wegen Nutzerfeedback gewählt?',
        'Gibt es die kompakte Liste in Coilwatch aufgrund von Kundeninterviews?',
        'Timo wählte die kompakte Liste in Coilwatch dank Nutzerbefragungen.',
      ],
    },
  },
  {
    name: 'the same yes/no without a premise stays complete',
    offered: ['coilwatch-mobile-dashboard', 'coilwatch-push-notifications'],
    survive: ['coilwatch-mobile-dashboard'],
    complete: true,
    questions: {
      en: [
        'Did Timo choose a compact list for Coilwatch?',
        'Does Coilwatch use a compact list?',
      ],
      de: [
        'Wählte Timo eine kompakte Liste für Coilwatch?',
        'Nutzt Coilwatch eine kompakte Liste?',
      ],
    },
  },
  {
    name: 'the date of an update is not the date of the event it plans',
    offered: ['hearthcoil-release-plan'],
    survive: ['hearthcoil-release-plan'],
    complete: false,
    questions: {
      en: [
        'On which date will Hearthcoil be released on Steam?',
        'When exactly will Hearthcoil come out on Steam?',
      ],
      de: [
        'An welchem Datum erscheint Hearthcoil auf Steam?',
        'Wann genau wird Hearthcoil auf Steam veröffentlicht?',
      ],
    },
  },
  {
    name: 'the release plan itself stays complete',
    offered: ['hearthcoil-release-plan'],
    survive: ['hearthcoil-release-plan'],
    complete: true,
    questions: {
      en: [
        'Does Timo plan to release Hearthcoil independently on Steam?',
        'What did Timo say in his November update about releasing Hearthcoil?',
      ],
      de: [
        'Plant Timo, Hearthcoil unabhängig auf Steam zu veröffentlichen?',
        'Was schreibt Timo in seinem November-Update über die Veröffentlichung von Hearthcoil?',
      ],
    },
  },
  {
    name: 'a how question keeps its condition as context',
    offered: ['spotify-recovery'],
    survive: ['spotify-recovery'],
    complete: true,
    questions: {
      en: [
        'How did Timo keep the SpotifyTracker listening log intact after downtime?',
        'How does SpotifyTracker recover its history after an outage?',
      ],
      de: [
        'Wie hat Timo das Hörprotokoll von SpotifyTracker nach Ausfällen intakt gehalten?',
        'Wie stellt SpotifyTracker den Verlauf nach einem Absturz wieder her?',
      ],
    },
  },
  {
    name: 'why self-host: a how fact is not a why',
    offered: ['portfolio-website-architecture', 'portfolio-spoken-languages'],
    survive: ['portfolio-website-architecture'],
    complete: false,
    questions: {
      en: [
        'Why does Timo self-host this website?',
        'What is the reason Timo hosts this site on his own hardware?',
      ],
      de: [
        'Warum hostet Timo diese Website selbst?',
        'Aus welchem Grund betreibt Timo diese Website auf eigener Hardware?',
      ],
    },
  },
  {
    name: 'the unqualified compact-list why stays complete',
    offered: ['coilwatch-mobile-dashboard', 'coilwatch-push-notifications'],
    survive: ['coilwatch-mobile-dashboard'],
    complete: true,
    questions: {
      en: [
        'Why did Timo go with a compact list for Coilwatch instead of big cards?',
        'What was the reason for Coilwatch using a compact list rather than large cards?',
      ],
      de: [
        'Warum hat Timo in Coilwatch eine kompakte Liste statt grosser Karten gewählt?',
        'Aus welchem Grund nutzt Coilwatch eine kompakte Liste statt grosser Karten?',
      ],
    },
  },
];

const SELECTORS: { name: string; verdict: Verdict; selects: boolean }[] = [
  { name: 'optimistic', verdict: 'answer', selects: true },
  { name: 'partial', verdict: 'partial', selects: true },
  { name: 'abstaining', verdict: 'unknown', selects: false },
];

const byId = (id: string) => facts.find((fact) => fact.id === id)!;

async function select(
  question: string,
  locale: Locale,
  ids: string[],
  verdict: Verdict,
  selects: boolean,
) {
  const candidates = ids.map(byId);
  const slots = selects ? candidates.map((_, index) => index + 1) : [];
  const selector: SelectFacts = vi.fn(async () => ({ slots, status: verdict }));
  const result = await askModel(
    selector,
    question,
    locale,
    candidates,
    AbortSignal.timeout(SIGNAL_MS),
  );
  return { result, calls: vi.mocked(selector).mock.calls.length };
}

const rows = CASES.flatMap((testCase) =>
  (['en', 'de'] as const).flatMap((locale) =>
    testCase.questions[locale].map((question, variant) => ({
      testCase,
      locale,
      question,
      label: `${testCase.name} · ${locale} ${variant ? 'paraphrase' : 'literal'}`,
    })),
  ),
);

describe.each(SELECTORS)('model selection, $name selector', (selector) => {
  it.each(rows)('$label', async ({ testCase, locale, question }) => {
    for (const ids of [testCase.offered, [...testCase.offered].reverse()]) {
      const { result, calls } = await select(
        question,
        locale,
        ids,
        selector.verdict,
        selector.selects,
      );
      expect(calls).toBe(SINGLE_CALL);
      const retained = result?.claims.map(({ id }) => id) ?? [];
      if (!selector.selects) {
        expect(retained).toEqual([]);
        continue;
      }
      expect(retained.sort()).toEqual([...testCase.survive].sort());
      if (testCase.complete) {
        if (selector.verdict === 'answer')
          expect(result?.status).toBe('answer');
      } else expect(result?.status).not.toBe('answer');
    }
  });
});

describe('deterministic selection never completes an unqualified match', () => {
  it.each(rows.filter(({ testCase }) => !testCase.complete))(
    '$label',
    ({ locale, question, testCase }) => {
      const { fallback } = prepareQuestion(question, locale);
      expect(fallback.status).not.toBe('answer');
      for (const { id } of fallback.claims)
        expect(testCase.survive).toContain(id);
    },
  );
});

describe('a compound question never completes on its supported clause alone', () => {
  const COMPOUND: { question: string; locale: Locale; offered: string }[] = [
    {
      question: 'Did Timo work at Carini in 2014 and what is Tutto?',
      locale: 'en',
      offered: 'carini-dates',
    },
    {
      question: 'Was Hearthcoil built in 2019 and what is Tutto?',
      locale: 'en',
      offered: 'hearthcoil-game',
    },
  ];
  it.each(COMPOUND)('$question', async ({ question, locale, offered }) => {
    const { result } = await select(
      question,
      locale,
      [offered],
      'answer',
      true,
    );
    expect(result?.status).not.toBe('answer');
    expect(result?.claims.map(({ id }) => id)).toEqual([offered]);
  });
});
