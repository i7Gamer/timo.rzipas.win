import { describe, expect, it } from 'vitest';
import { shortlist } from '../../../services/ask/selection.ts';
import { publicFactBundle } from './version.ts';

const ids = (question: string) => shortlist(question).map(({ id }) => id);

describe('inflected and plural question words', () => {
  it('matches an inflected adjective against its base alias', () => {
    expect(ids('Welche technischen Aufgaben hatte Timo bei Carini?')).toContain(
      'carini-team',
    );
  });

  it('keeps the same inflected question on its own subject', () => {
    expect(
      ids('Welche technischen Aufgaben hatte Timo bei Abacus?'),
    ).not.toContain('carini-team');
  });

  it('matches a plural question word against a singular alias', () => {
    expect(ids('Which code reviews did Timo do at Abacus?')).toContain(
      'abacus-reviews-tests',
    );
  });

  it('matches a singular question word against a plural topic', () => {
    expect(
      ids('Which coding agent does the Hearthcoil supervisor coordinate?'),
    ).toContain('hearthcoil-supervisor');
  });

  it('matches a declined “this” against the source topic', () => {
    expect(
      ids('Ändert sich beim Sprachwechsel in diesem Portfolio die URL?'),
    ).toContain('portfolio-website-architecture');
    expect(ids('Wie läuft der Sprachwechsel auf dieser Website ab?')).toContain(
      'portfolio-website-architecture',
    );
  });

  it('does not let a declined “this” reach another subject', () => {
    expect(
      ids('Ändert sich beim Sprachwechsel in diesem Spiel die URL?'),
    ).not.toContain('portfolio-website-architecture');
  });

  it('matches an inflected own-infrastructure topic', () => {
    expect(
      ids('Welche Ziele hat Timo mit seiner eigenen Infrastruktur?'),
    ).toContain('homelab-motivation');
    expect(ids("What are Timo's goals for his own infrastructure?")).toContain(
      'homelab-motivation',
    );
  });

  it('adds no fact when the stem belongs to nothing', () => {
    expect(ids('Welche Ziele hat die Bundesliga mit ihren Stadien?')).toEqual(
      [],
    );
  });
});

describe('German beginners and compounds', () => {
  it('finds the tutoring fact for an Einsteiger question', () => {
    expect(ids('Hat Timo schon Einsteiger unterrichtet?')).toContain(
      'tutoring',
    );
  });

  it('keeps a compound that is itself an alias as one word', () => {
    expect(ids('Gab es eine Klassenwebsite?')).toContain(
      'htl-dornbirn-class-website',
    );
  });

  it('does not split a compound into a narrower subject', () => {
    expect(
      ids('Welche Messanbieter und Laufzeiten gibt es bei MySpeed?'),
    ).toEqual(expect.not.arrayContaining(['spotify-compare-performance']));
  });
});

describe('languages listed on the CV', () => {
  it.each([
    "Which languages are listed on Timo's CV?",
    'Which languages are on his CV?',
    'Welche Sprachen stehen im Lebenslauf?',
    'Welche Sprachen stehen in Timos Lebenslauf?',
  ])('offers the spoken languages for “%s”', (question) => {
    expect(ids(question)).toContain('portfolio-spoken-languages');
  });

  it.each([
    "Which programming languages are listed on Timo's CV?",
    'Welche Programmiersprachen stehen im Lebenslauf?',
    'Which languages does Hearthcoil support?',
  ])('does not offer the spoken languages for “%s”', (question) => {
    expect(ids(question)).not.toContain('portfolio-spoken-languages');
  });
});

describe('Tutto online mode', () => {
  it.each([
    'Does Tutto have an online mode?',
    'Bietet Tutto einen Online-Modus?',
  ])('retrieves tutto-modes for “%s”', (question) => {
    expect(ids(question)).toContain('tutto-modes');
  });
});

describe('the browser index', () => {
  const bundle = publicFactBundle();
  const aliasesOf = (id: string) =>
    bundle.facts.find((fact) => fact.id === id)?.aliases ?? [];

  it('lists the CV language phrasings of the spoken-languages fact', () => {
    expect(aliasesOf('portfolio-spoken-languages')).toEqual(
      expect.arrayContaining(['languages on his cv', 'sprachen im lebenslauf']),
    );
  });
});
