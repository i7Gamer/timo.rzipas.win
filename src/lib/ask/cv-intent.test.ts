import { describe, expect, it } from 'vitest';
import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import { planQuestion } from './clause-plan';
import { cvRequest } from './cv-download';
import { asksCvLanguages, asksCvProjects } from './reviewed-questions';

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

describe('a request for the CV’s content is not a file request', () => {
  it.each([
    ['Show me the projects on your CV', EN],
    ['Zeig mir die Projekte in deinem Lebenslauf', DE],
    ['List the projects in your resume', EN],
    ['Nenne die Projekte in deinem Lebenslauf', DE],
  ] as const)('%s', (question, page) => {
    expect(cvRequest(question, page)).toBeNull();
    expect(planQuestion(question, page).documents).toBeUndefined();
    expect(asksCvProjects(normalize(question))).toBe(true);
  });
});

describe('a wish for a named edition is a file request', () => {
  it.each([
    ['I would like the German CV', EN, [DE]],
    ["I'd like the English resume", DE, [EN]],
    ['Ich hätte gern den deutschen Lebenslauf', DE, [DE]],
    ['Ich möchte gern den englischen Lebenslauf', EN, [EN]],
    ['I would like your CV', EN, [EN, DE]],
  ] as const)('%s', (question, page, documents) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toBeUndefined();
    expect(planQuestion(question, page).action).toBe('document');
  });

  it('wanting to know about the CV is not a file request', () => {
    expect(cvRequest('I would like to know what the CV says', EN)).toBeNull();
  });
});

describe('an explicit edition that does not exist is not an unspecified one', () => {
  it.each([
    ['Send me the CV in Romansh', EN],
    ['Send me the CV in Korean', EN],
    ['Send me the CV in Swedish', EN],
    ['Schick mir den Lebenslauf auf Rätoromanisch', DE],
    ['Schick mir den Lebenslauf auf Koreanisch', DE],
    ['Schick mir den Lebenslauf auf Schwedisch', DE],
  ] as const)('%s: no file, and it says so', (question, page) => {
    expect(cvRequest(question, page)).toMatchObject({
      documents: [],
      unavailable: true,
    });
    expect(planQuestion(question, page)).toMatchObject({
      action: 'document',
      documents: [],
      unavailable: true,
    });
  });

  it.each([
    ['And in Swedish?', EN],
    ['Und auf Schwedisch?', DE],
    ['What about Korean?', EN],
  ] as const)('%s after a CV turn stays on the CV', (question, page) => {
    const plan = planQuestion(question, page, [EN, DE]);
    expect(plan).toMatchObject({
      action: 'document',
      documents: [],
      unavailable: true,
    });
  });

  it('without a CV turn before it, a language alone is not a CV question', () => {
    expect(planQuestion('And in Swedish?', EN).documents).toBeUndefined();
  });
});

describe('a refused edition and a requested one in the same turn', () => {
  it.each([
    ["I don't want the CV in German. Please send me the English CV", EN],
    [
      'Ich möchte den Lebenslauf nicht auf Deutsch. Bitte schick mir den englischen Lebenslauf',
      DE,
    ],
  ] as const)('%s offers exactly the English file', (question, page) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual([EN]);
    expect(request?.declined).toBeUndefined();
    expect(request?.fact).toBeUndefined();
    expect(planQuestion(question, page).documents).toEqual([EN]);
  });
});
