// One intent result for CV editions: which files are requested, which editions
// do not exist, and what a short follow-up stays on. Bilingual, paraphrased.
import { describe, expect, it } from 'vitest';
import type { Locale } from '../../i18n';
import { planQuestion } from './clause-plan';

type Expectation = { documents: Locale[]; unavailable?: true };

const UNAVAILABLE: Expectation = { documents: [], unavailable: true };
const EN_ONLY: Expectation = { documents: ['en'] };
const DE_ONLY: Expectation = { documents: ['de'] };

const CASES: [string, Expectation][] = [
  // editions that do not exist
  ['Send me the Basque CV', UNAVAILABLE],
  ['Schick mir den baskischen Lebenslauf', UNAVAILABLE],
  ['Can I get the Catalan resume?', UNAVAILABLE],
  ['Kann ich den katalanischen Lebenslauf haben?', UNAVAILABLE],
  ['Send me the Swiss German CV', UNAVAILABLE],
  ['Schick mir den Lebenslauf auf Schweizerdeutsch', UNAVAILABLE],
  ['Ich möchte den Lebenslauf auf Schweizer Deutsch', UNAVAILABLE],
  ['I would like the Swedish CV', UNAVAILABLE],
  ['Ich möchte den schwedischen Lebenslauf', UNAVAILABLE],
  ['Do you have a Swedish CV?', UNAVAILABLE],
  ['Hast du einen schwedischen Lebenslauf?', UNAVAILABLE],
  // a rejected edition followed by the wanted one
  ["I don't want the German CV, but please send me the English CV", EN_ONLY],
  ["I don't want the English CV, but please send me the German CV", DE_ONLY],
  [
    'Ich möchte nicht den deutschen Lebenslauf, aber schick mir bitte den englischen',
    EN_ONLY,
  ],
  [
    'Ich möchte nicht den englischen Lebenslauf, aber schick mir bitte den deutschen',
    DE_ONLY,
  ],
  // availability questions are file requests, not model calls
  ['Do you have an English CV?', EN_ONLY],
  ['Hast du einen englischen Lebenslauf?', EN_ONLY],
  ['Is there a German resume?', DE_ONLY],
  ['Gibt es einen deutschen Lebenslauf?', DE_ONLY],
  // existing behaviour stays
  ['Send me the CV', { documents: ['en', 'de'] }],
  ['Schick mir den Lebenslauf', { documents: ['de', 'en'] }],
];

describe('one intent for CV editions', () => {
  it.each(CASES)('%s', (question, expected) => {
    const page: Locale = /[äöü]|schick|hast|gibt|ich /i.test(question)
      ? 'de'
      : 'en';
    const plan = planQuestion(question, page);
    expect(plan.action).toBe('document');
    expect(plan.factQuestion).toBeUndefined();
    expect(plan.documents).toEqual(expected.documents);
    expect(plan.unavailable).toBe(expected.unavailable);
  });
});

describe('the reply language follows the request, not the page', () => {
  it.each([
    ['Do you have an English CV?', 'de', 'en'],
    ['Hast du einen englischen Lebenslauf?', 'en', 'de'],
  ] as const)('%s', (question, page, reply) => {
    expect(planQuestion(question, page).replyLocale).toBe(reply);
  });
});

describe('a short follow-up stays on the CV after an unavailable edition', () => {
  it.each([
    ['German?', ['de']],
    ['Deutsch?', ['de']],
    ['And in English?', ['en']],
    ['Und auf Englisch?', ['en']],
  ] as const)('%s', (question, documents) => {
    const plan = planQuestion(question, 'en', [], true);
    expect(plan.action).toBe('document');
    expect(plan.documents).toEqual(documents);
  });

  it('another missing edition stays unavailable', () => {
    const plan = planQuestion('And in Swedish?', 'en', [], true);
    expect(plan.documents).toEqual([]);
    expect(plan.unavailable).toBe(true);
  });

  it('without a CV turn before it, "German?" is no file request', () => {
    expect(planQuestion('German?', 'en', [], false).action).toBe('fact');
  });
});
