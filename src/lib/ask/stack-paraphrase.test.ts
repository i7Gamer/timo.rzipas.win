import { describe, expect, it } from 'vitest';
import { prepareQuestion } from '../../../services/ask/selection';

const ids = (question: string, locale: 'en' | 'de') =>
  prepareQuestion(question, locale).fallback.claims.map((claim) => claim.id);

describe('language questions about any project with a reviewed stack fact', () => {
  it.each([
    [
      'Which programming language is MySpeed written in?',
      'en',
      'myspeed-stack',
    ],
    ['What language does Tutto use?', 'en', 'tutto-stack'],
    ['What backend language does the MySpeed fork use?', 'en', 'myspeed-stack'],
    [
      'In welcher Programmiersprache ist MySpeed geschrieben?',
      'de',
      'myspeed-stack',
    ],
    ['Welche Sprache verwendet Tutto?', 'de', 'tutto-stack'],
    ['Mit welcher Sprache wurde Tutto gebaut?', 'de', 'tutto-stack'],
  ] as const)('answers %s', (question, locale, id) => {
    expect(ids(question, locale)).toEqual([id]);
  });

  it.each([
    ['Which programming language is Hearthcoil written in?', 'en'],
    ['What language does Carini use?', 'en'],
    ['Welche Sprache verwendet Hearthcoil?', 'de'],
    ['What language does Tutto use on Android?', 'en'],
    ['Welche Sprache verwendet MySpeed auf dem Raspberry Pi?', 'de'],
  ] as const)('abstains for %s', (question, locale) => {
    expect(ids(question, locale)).toEqual([]);
  });
});

describe('language paraphrases about SpotifyTracker', () => {
  it.each([
    ['What backend language does SpotifyTracker use?', 'en'],
    ['Which programming language is SpotifyTracker written in?', 'en'],
    ['What language is SpotifyTracker built with?', 'en'],
    ['Welche Backend-Sprache verwendet SpotifyTracker?', 'de'],
    ['In welcher Programmiersprache ist SpotifyTracker geschrieben?', 'de'],
    ['Mit welcher Sprache wurde SpotifyTracker gebaut?', 'de'],
  ] as const)('answers %s with the Python fact', (question, locale) => {
    expect(ids(question, locale)).toEqual(['spotify-python']);
  });

  it.each([
    ['What is the backend language of SpotifyTracker on Windows?', 'en'],
    ['Which language does SpotifyTracker use for its mobile app?', 'en'],
    ['Welche Backend-Sprache verwendet SpotifyTracker auf Windows?', 'de'],
    ['Welche Sprache nutzt SpotifyTracker fuer die Android-App?', 'de'],
  ] as const)('does not guess for %s', (question, locale) => {
    expect(ids(question, locale)).not.toContain('spotify-python');
  });
});
