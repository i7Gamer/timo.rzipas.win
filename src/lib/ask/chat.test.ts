import { describe, expect, it } from 'vitest';
import development from '../../../tests/ask/questions/development.json';
import regression from '../../../tests/ask/questions/regression.json';
import visitor from '../../../tests/ask/questions/visitor.json';
import {
  cvRequest,
  questionLocale,
  replyLanguage,
  socialReply,
  unknownReply,
} from './chat';

const questions = [...visitor, ...development, ...regression];

describe('small talk', () => {
  it.each([
    'Hi',
    'hello there!',
    'Hey',
    'Good morning',
    'Thanks!',
    'thank you',
  ])('answers %s in the page', (text) =>
    expect(socialReply(text, 'en')).toBeTruthy(),
  );
  it.each(['Hallo', 'Grüezi', 'Guten Tag', 'Danke dir', 'Vielen Dank!', 'ok'])(
    'beantwortet %s in der Seite',
    (text) => expect(socialReply(text, 'de')).toBeTruthy(),
  );
  it.each([
    'Hi, what does Timo do?',
    'Is his homelab cool?',
    'Thanks, and what about Tutto?',
    'Help me understand Hearthcoil',
  ])('leaves %s to the gateway', (text) =>
    expect(socialReply(text, 'en')).toBeNull(),
  );
  it('takes no real question away from the gateway', () => {
    for (const { question } of questions) {
      expect(socialReply(question, 'en'), question).toBeNull();
      expect(replyLanguage(question), question).toBeNull();
    }
  });
  it('varies the reply to an open question', () => {
    expect(unknownReply('en', 0)).not.toBe(unknownReply('en', 1));
    expect(unknownReply('en', 0)).toBe(unknownReply('en', 2));
  });
});

describe('languages', () => {
  it.each([
    ['In English please', 'en'],
    ['Please answer in German', 'de'],
    ['Auf Deutsch bitte', 'de'],
    ['Kannst du auf Englisch antworten?', 'en'],
  ])('%s asks for %s', (text, locale) =>
    expect(replyLanguage(text)).toBe(locale),
  );
  it.each(['Is the CV in German?', 'Does Timo speak English?', 'English'])(
    '%s asks for no change',
    (text) => expect(replyLanguage(text)).toBeNull(),
  );
  it.each([
    ['Was kostet SpotifyTracker?', 'de'],
    ['Was SpotifyTracker a rewrite?', 'en'],
    ['Wo wohnt er?', 'de'],
    ['Where does he live?', 'en'],
  ])('%s is %s', (text, locale) => {
    expect(questionLocale(text, 'en')).toBe(locale);
    expect(questionLocale(text, 'de')).toBe(locale);
  });
  it('keeps the current language for a bare name', () => {
    expect(questionLocale('Tutto?', 'de')).toBe('de');
    expect(questionLocale('Tutto?', 'en')).toBe('en');
  });
  it('recognises the language of the evaluation questions', () => {
    for (const { question, locale } of questions)
      expect(questionLocale(question, locale as 'en' | 'de'), question).toBe(
        locale,
      );
  });
});

describe('CV requests', () => {
  it.each([
    ['CV', 'en', ['en', 'de']],
    ['Can I download his resume?', 'en', ['en', 'de']],
    ['Send me the German CV', 'en', ['de', 'en']],
    ['Lebenslauf bitte', 'de', ['de', 'en']],
    ['Kann ich den Lebenslauf auf Englisch haben?', 'de', ['en', 'de']],
  ] as const)('%s is only the file', (text, locale, order) =>
    expect(cvRequest(text, locale)).toEqual({ fileOnly: true, order }),
  );
  it.each([
    'What does his CV say about Java?',
    'Which projects are listed in the CV?',
    'Was steht im Lebenslauf über Stadler?',
  ])('%s also needs an answer', (text) =>
    expect(cvRequest(text, 'en')?.fileOnly).toBe(false),
  );
  it('ignores questions without a CV', () => {
    expect(cvRequest('Can I download Tutto?', 'en')).toBeNull();
  });
});
