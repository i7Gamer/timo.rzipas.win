// The CV project list is one inventory: the paraphrases route to it, and an
// ordinal after it picks the project in the order the list displayed.
import { describe, expect, it } from 'vitest';
import { prepareQuestion } from '../../../services/ask/selection.ts';
import { facts, normalize } from './catalog';
import { resolveListOrdinal } from './list-ordinal';
import { approvedAnswer } from './reviewed-questions';

const LIST = facts.find(({ id }) => id === 'cv-projects')!;
const ORDER = ['Hearthcoil', 'SpotifyTracker', 'MySpeed', 'Tutto'];

describe('questions about the projects the CV lists route to the inventory', () => {
  it.each([
    'Which projects does your CV list?',
    'Which projects does the CV list?',
    'Which projects are on the CV?',
    'What projects does Timo list in his resume?',
    'Which projects are named in your CV?',
    'CV projects',
    'Projekte im Lebenslauf?',
    'Welche Projekte nennt dein Lebenslauf?',
    'Welche Projekte listet der Lebenslauf auf?',
    'Welche Projekte stehen in deinem Lebenslauf?',
  ])('%s', (question) => {
    expect(approvedAnswer(normalize(question), question)?.ids).toEqual([
      'cv-projects',
    ]);
  });

  it.each([
    'Which certificates does your CV list?',
    'Welche Zertifikate nennt dein Lebenslauf?',
    'Which projects did Timo build?',
  ])('%s is not the inventory', (question) => {
    expect(approvedAnswer(normalize(question), question)?.ids).not.toEqual([
      'cv-projects',
    ]);
  });
});

describe('an ordinal after the CV list names the project in display order', () => {
  const history = (answer: string) => [{ question: 'x', answer }];
  it.each([
    ['Tell me about the first one', 'en', 0],
    ['And the second one?', 'en', 1],
    ['What about the third?', 'en', 2],
    ['Tell me more about the last one', 'en', 3],
    ['Erzähl mir vom ersten', 'de', 0],
    ['Und das zweite?', 'de', 1],
    ['Was ist mit dem dritten?', 'de', 2],
    ['Erzähl mir vom letzten', 'de', 3],
  ] as const)('%s', (question, locale, index) => {
    const resolved = resolveListOrdinal(question, history(LIST.answer[locale]));
    expect(resolved).toContain(ORDER[index]);
  });

  it('is null without a list before it, or for a question that is no ordinal', () => {
    expect(resolveListOrdinal('Tell me about the first one', [])).toBeNull();
    expect(
      resolveListOrdinal('Tell me about the first one', history('Hello')),
    ).toBeNull();
    expect(
      resolveListOrdinal('What is Tutto?', history(LIST.answer.en)),
    ).toBeNull();
  });

  it('keeps the order the answer displayed, whatever it is', () => {
    const reversed = 'Tutto, MySpeed, SpotifyTracker and Hearthcoil';
    expect(resolveListOrdinal('the first one', history(reversed))).toContain(
      'Tutto',
    );
  });

  it.each([
    ['Tell me about the first one', 'en', 'hearthcoil'],
    ['And the second one?', 'en', 'spotify'],
    ['Erzähl mir vom ersten', 'de', 'hearthcoil'],
    ['Tell me about the last one', 'en', 'tutto'],
  ] as const)(
    'the gateway policy selects %s: %s',
    (question, locale, source) => {
      const prepared = prepareQuestion(question, locale, [
        {
          question: 'Which projects does the CV list?',
          answer: LIST.answer[locale],
        },
      ]);
      const ids = [
        ...prepared.fallback.claims.map(({ id }) => id),
        ...prepared.candidates.map(({ id }) => id),
      ];
      expect(ids.length).toBeGreaterThan(0);
      expect(
        ids.every(
          (id) => facts.find((fact) => fact.id === id)?.sourceId === source,
        ),
      ).toBe(true);
      expect(ids).not.toContain('cv-degree');
    },
  );
});
