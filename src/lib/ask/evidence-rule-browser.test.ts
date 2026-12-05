// The browser fallback applies the same evidence rule: a page that merely
// names the subject is a navigation link, never evidence for an unrecorded
// premise, qualifier or reason: the keyword fallback never completes a why.
import { describe, expect, it } from 'vitest';
import { extractPage } from '../../../scripts/ask-content';
import type { Locale } from '../../i18n';
import { findSiteContent, parseSiteContent } from './site-content';

const PAGE: Record<Locale, string> = {
  en: '<main><h1>Coilwatch</h1><p>A mobile companion app for the Hearthcoil dashboard.</p><h2>Engineering decisions</h2><p>I chose a compact list over large cards because it shows more agents at once.</p><p>Push notifications first failed because the phone had no push permission.</p></main>',
  de: '<main><h1>Coilwatch</h1><p>Eine mobile Begleit-App für das Hearthcoil-Dashboard.</p><h2>Technische Entscheidungen</h2><p>Ich habe eine kompakte Liste statt grosser Karten gewählt, weil sie mehr Agenten gleichzeitig zeigt.</p><p>Push-Benachrichtigungen scheiterten zuerst, weil dem Telefon die Push-Berechtigung fehlte.</p></main>',
};
const HREF = '/projects/coilwatch/';

function index(locale: Locale) {
  return parseSiteContent(
    { locale, pages: [extractPage(PAGE[locale], HREF)] },
    locale,
  )!;
}

const excerpts = (result: ReturnType<typeof findSiteContent>) =>
  (result?.sources ?? []).flatMap((source) => source.excerpts);

describe.each([
  [
    'en',
    [
      'Why did Timo choose a compact list in Coilwatch after usability testing?',
      'Why did Coilwatch switch to a compact list once users had tested it?',
      'Was the Coilwatch compact list independently verified?',
      'Did anyone outside confirm the Coilwatch push notifications work?',
      'Why a compact list over large cards in Coilwatch?',
      'Did Timo choose Coilwatch’s compact list after usability testing?',
      'Did Timo pick a compact list in Coilwatch because of user feedback?',
    ],
    [
      'Does Coilwatch use a compact list over large cards?',
      'Does Coilwatch have a compact list over large cards?',
    ],
  ],
  [
    'de',
    [
      'Warum hat Timo in Coilwatch nach Usability-Tests eine kompakte Liste gewählt?',
      'Weshalb wurde Coilwatch nach Nutzertests auf eine kompakte Liste umgestellt?',
      'Wurde die kompakte Liste in Coilwatch unabhängig überprüft?',
      'Hat jemand Externes die Push-Benachrichtigungen von Coilwatch bestätigt?',
      'Warum eine kompakte Liste statt grosser Karten in Coilwatch?',
      'Wählte Timo die kompakte Liste in Coilwatch nach einem Usability-Test?',
      'Hat Timo die kompakte Liste in Coilwatch wegen Nutzerfeedback gewählt?',
    ],
    [
      'Nutzt Coilwatch eine kompakte Liste statt grosser Karten?',
      'Hat Coilwatch eine kompakte Liste statt grosser Karten?',
    ],
  ],
] as const)('browser fallback in %s', (locale, unrecorded, recorded) => {
  it.each(unrecorded)('%s: a related page is a link, not evidence', (q) => {
    const result = findSiteContent(q, index(locale));
    expect(excerpts(result)).toEqual([]);
    expect(result?.status).not.toBe('answer');
  });

  it.each(recorded)('%s: the recorded statement is evidence', (q) => {
    const result = findSiteContent(q, index(locale));
    expect(result?.status).toBe('answer');
    expect(excerpts(result).join(' ')).toMatch(/compact list|kompakte Liste/);
  });
});

describe('a page that records the choice but no reason', () => {
  const NO_REASON: Record<Locale, string> = {
    en: '<main><h1>Coilwatch</h1><h2>Engineering decisions</h2><p>The app shows agents in a compact list instead of large cards.</p></main>',
    de: '<main><h1>Coilwatch</h1><h2>Technische Entscheidungen</h2><p>Die App zeigt Agenten in einer kompakten Liste statt grosser Karten.</p></main>',
  };
  it.each([
    ['en', 'Why a compact list instead of large cards in Coilwatch?'],
    ['de', 'Warum eine kompakte Liste statt grosser Karten in Coilwatch?'],
  ] as const)('%s: %s is a link, not an answer', (locale, question) => {
    const content = parseSiteContent(
      { locale, pages: [extractPage(NO_REASON[locale], HREF)] },
      locale,
    )!;
    const result = findSiteContent(question, content);
    expect(excerpts(result)).toEqual([]);
    expect(result?.status).not.toBe('answer');
  });
});
