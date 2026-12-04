import { describe, expect, it } from 'vitest';
import { askModel } from '../../../services/ask/selection';
import { facts } from './catalog';
import { coversRequest } from './evidence-rule';

const byId = (ids: readonly string[]) =>
  ids.map((id) => facts.find((fact) => fact.id === id)!);

const MODES = ['tutto-modes'];

/** Audience or use-context wording that the multiplayer fact says nothing about. */
const audience = [
  ['Can Tutto multiplayer modes be used in the classroom?', 'en'],
  ['Does Tutto have multiplayer modes that work in class?', 'en'],
  ['Are the Tutto multiplayer modes suitable for students?', 'en'],
  ['Can pupils play Tutto multiplayer modes together?', 'en'],
  ['Can teachers use the Tutto multiplayer modes?', 'en'],
  ['Does Tutto offer multiplayer modes for teachers?', 'en'],
  ['Kann man die Mehrspielermodi von Tutto im Unterricht nutzen?', 'de'],
  ['Hat Tutto Mehrspielermodi für den Unterricht?', 'de'],
  ['Können Schüler die Tutto-Mehrspielermodi nutzen?', 'de'],
  ['Können Lehrer die Mehrspielermodi von Tutto nutzen?', 'de'],
  ['Gibt es bei Tutto Mehrspielermodi für Schulklassen?', 'de'],
  ['Could my kids play Tutto together online?', 'en'],
  ['Can children play Tutto online against each other?', 'en'],
  ['Is Tutto fun for the whole family online?', 'en'],
  ['Are the Tutto multiplayer modes suitable for young players?', 'en'],
  ['Are the Tutto online modes age appropriate?', 'en'],
  ['Können Kinder bei Tutto online gegeneinander spielen?', 'de'],
  ['Können meine Kinder Tutto online zusammen spielen?', 'de'],
  ['Können Jugendliche Tutto online spielen?', 'de'],
  ['Ist Tutto online für die ganze Familie geeignet?', 'de'],
  ['Sind die Tutto Spielmodi kindgerecht?', 'de'],
  ['Sind die Tutto Online Modi altersgerecht?', 'de'],
] as const;

/** The same requests without an audience stay complete. */
const plain = [
  ['Does Tutto have multiplayer modes?', 'en'],
  ['Can people play Tutto multiplayer modes together?', 'en'],
  ['Hat Tutto Mehrspielermodi?', 'de'],
  ['Können mehrere Leute Tutto zusammen spielen?', 'de'],
  ['Can friends play Tutto online together?', 'en'],
  ['Können Freunde bei Tutto online gegeneinander spielen?', 'de'],
] as const;

const run = (question: string, locale: 'en' | 'de') =>
  askModel(
    async () => ({ status: 'answer', slots: [1] }),
    question,
    locale,
    byId(MODES),
    new AbortController().signal,
  );

describe('audience and use-context evidence', () => {
  it.each(audience)('%s is not covered by the modes fact', (question) => {
    expect(coversRequest(question, MODES)).toBe(false);
  });

  it.each(audience)(
    'keeps the supported part of "%s" as partial',
    async (question, locale) => {
      const result = await run(question, locale);
      expect(result).toMatchObject({ status: 'partial' });
      expect(result?.claims.length).toBeGreaterThan(0);
    },
  );

  it.each(plain)('%s stays complete', async (question, locale) => {
    expect(coversRequest(question, MODES)).toBe(true);
    expect(await run(question, locale)).toMatchObject({ status: 'answer' });
  });
});

const STADLER = ['stadler-vpn', 'early-stadler'];
const PYTHON = ['spotify-python'];

describe('skill wording names its technology', () => {
  it.each([
    'Does Timo have experience with Rust?',
    'What is your technical background with Rust?',
    'Did Timo write Rust at Stadler?',
    'Has Timo worked with Rust at Stadler?',
    'Hatte Timo schon Erfahrung mit Rust?',
    'Hat Timo bei Stadler mit Rust gearbeitet?',
  ])('%s is not covered by generic Stadler evidence', (question) => {
    expect(coversRequest(question, STADLER)).toBe(false);
  });

  it.each([
    'Does Timo have experience with Python?',
    'Did Timo write Python for SpotifyTracker?',
    'Hat Timo Erfahrung mit Python?',
    'Hat Timo mit Python gearbeitet?',
  ])('%s stays covered when the facts record the technology', (question) => {
    expect(coversRequest(question, PYTHON)).toBe(true);
  });
});

describe('writing verbs without a named technology', () => {
  it.each([
    'Did Timo write every single technical chapter of the CARINI thesis?',
    'Did Timo write the report at Stadler?',
  ])('%s names no technology', (question) => {
    expect(coversRequest(question, ['carini-team'])).toBe(true);
  });
});
