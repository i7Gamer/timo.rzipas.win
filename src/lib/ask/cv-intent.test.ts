import { describe, expect, it } from 'vitest';
import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import { planQuestion } from './clause-plan';
import { cvRequest } from './cv-download';
import { asksCvLanguages } from './reviewed-questions';

const EN: Locale = 'en';
const DE: Locale = 'de';

// One planner reads polarity, edition and reference for every CV turn: a file
// request, a question about what the CV says, and Timo's own skills stay apart.
describe('a refused file request offers no file and keeps the question', () => {
  it.each([
    [
      "Don't send me your CV. Which languages do you speak?",
      EN,
      'Which languages do you speak?',
    ],
    [
      'Do not send me the resume, which languages do you speak?',
      EN,
      'which languages do you speak?',
    ],
    [
      'Schick mir deinen Lebenslauf nicht. Welche Sprachen sprichst du?',
      DE,
      'Welche Sprachen sprichst du?',
    ],
    [
      'Bitte keinen Lebenslauf schicken. Welche Sprachen sprichst du?',
      DE,
      'Welche Sprachen sprichst du?',
    ],
  ])('%s', (question, page, fact) => {
    const request = cvRequest(question, page);
    expect(request).toMatchObject({ declined: true, documents: [], fact });
    const plan = planQuestion(question, page);
    expect(plan.action).toBe('fact');
    expect(plan.documents).toBeUndefined();
    expect(plan.factQuestion).toBe(fact);
  });

  it.each([
    ["Don't send me your CV", EN],
    ['Schick mir deinen Lebenslauf nicht', DE],
  ])('%s alone asks for nothing', (question, page) => {
    expect(cvRequest(question, page)).toBeNull();
    expect(planQuestion(question, page).documents).toBeUndefined();
  });
});

describe('a file request is read from the want, not only the verb', () => {
  it.each([
    ['I want to download your CV', EN, [EN, DE]],
    ['I would like to download the resume', DE, [DE, EN]],
    ['Ich möchte deinen Lebenslauf herunterladen', DE, [DE, EN]],
    ['Ich will den Lebenslauf runterladen', EN, [EN, DE]],
    ['I need your CV as a PDF', EN, [EN, DE]],
  ] as const)('%s', (question, page, documents) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toBeUndefined();
    expect(planQuestion(question, page).action).toBe('document');
  });
});

describe('the edition names which files, in any wording', () => {
  it.each([
    ['Send me the CV in both languages', EN, [EN, DE]],
    ['Send me the CV in all languages', DE, [EN, DE]],
    ['Schick mir den Lebenslauf in beiden Sprachen', DE, [EN, DE]],
    ['Schick mir den Lebenslauf in allen Sprachen', DE, [EN, DE]],
    ['Send me the CV in English and German', EN, [EN, DE]],
    ['Send me the German CV in both languages', EN, [EN, DE]],
  ] as const)('%s', (question, page, documents) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toBeUndefined();
  });

  it.each([
    ['Send me the CV in French', EN],
    ['Schick mir den Lebenslauf auf Französisch', DE],
    ['Can I download the CV in Spanish?', EN],
    ['Gibt es den Lebenslauf auf Italienisch als PDF?', DE],
  ] as const)('%s: no such file, and it says so', (question, page) => {
    const request = cvRequest(question, page);
    expect(request).toMatchObject({ documents: [], unavailable: true });
    expect(planQuestion(question, page).documents).toEqual([]);
  });

  it('offers the file that exists when another language is also named', () => {
    expect(
      cvRequest('Send me the CV in French or English', EN)?.documents,
    ).toEqual([EN]);
    expect(
      cvRequest('Send me the CV in French or English', EN),
    ).not.toHaveProperty('unavailable');
  });

  it('an excluded language is not an unavailable one', () => {
    expect(
      cvRequest('Send me the CV, not the German one, nor the English', EN),
    ).not.toHaveProperty('unavailable');
  });
});

describe('a question about the CV is not a file request and not Timo’s skills', () => {
  it.each([
    ['In which language was the CV originally written?', EN],
    ['In welcher Sprache wurde der Lebenslauf ursprünglich geschrieben?', DE],
    ['Which language is the CV written in?', EN],
    ['In welcher Sprache ist der Lebenslauf verfasst?', DE],
  ] as const)('%s', (question, page) => {
    expect(cvRequest(question, page)).toBeNull();
    expect(asksCvLanguages(normalize(question))).toBe(false);
  });

  it.each([
    ['Which projects are on your CV?', EN],
    ['Welche Projekte stehen in deinem Lebenslauf?', DE],
  ] as const)('%s asks for content, with no file', (question, page) => {
    expect(cvRequest(question, page)).toBeNull();
    expect(planQuestion(question, page).documents).toBeUndefined();
  });

  it.each([
    ['Which languages are listed on the CV?', EN],
    ['Welche Sprachen stehen im Lebenslauf?', DE],
  ] as const)('%s is still Timo’s spoken languages', (question, page) => {
    expect(cvRequest(question, page)).toBeNull();
    expect(asksCvLanguages(normalize(question))).toBe(true);
  });
});

describe('a pronoun after a file resolves to the CV', () => {
  it.each([
    ['Give me the German CV and tell me which languages are in it', EN],
    [
      'Gib mir den deutschen Lebenslauf und sag mir, welche Sprachen darin stehen',
      DE,
    ],
    ['Send me the CV and which languages does it list?', EN],
  ] as const)('%s', (question, page) => {
    const request = cvRequest(question, page);
    expect(request?.documents.length).toBeGreaterThan(0);
    expect(asksCvLanguages(normalize(request?.fact ?? ''))).toBe(true);
    expect(planQuestion(question, page).factQuestion).toBe(request?.fact);
  });

  it('a pronoun with no file before it is left as it is', () => {
    expect(cvRequest('Which languages are in it?', EN)).toBeNull();
  });
});
