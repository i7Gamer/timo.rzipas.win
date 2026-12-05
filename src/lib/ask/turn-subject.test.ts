// One decision for every turn: which subject does this question carry?
// Browser and gateway share resolveTurn; the subject comes from the claim IDs
// the previous turn presented, never from its answer text.
import { describe, expect, it } from 'vitest';
import { facts, sourceLink, sources } from './catalog';
import { MAX_TURN_CLAIMS } from './history';
import type { ChatTurn } from './history';
import {
  focusFactIds,
  listedProjects,
  resolveTurn,
  shownFactIds,
} from './turn-subject';

const answered = (
  question: string,
  ...claimIds: string[]
): ChatTurn & { claimIds: string[] } => ({
  question,
  answer: 'Some displayed answer.',
  claimIds,
});
const tutoring = answered('Did Timo tutor programming beginners?', 'tutoring');
const carini = answered('Did Timo work at Carini in 2014?', 'carini-dates');
const list = answered('Which projects does the CV list?', 'cv-projects');
const topicsOf = (id: string) =>
  sources[facts.find((fact) => fact.id === id)!.sourceId].topics.join(' ');

describe('the same subject', () => {
  it.each([
    ['And which institution was that at?', 'en'],
    ['What about the database?', 'en'],
    ['Did he use Docker there?', 'en'],
    ['Und an welcher Hochschule war das?', 'de'],
    ['Wie lange war er dort?', 'de'],
  ])('%s carries the claims of the previous turn', (question) => {
    const resolved = resolveTurn([tutoring], question);
    expect(resolved).toMatchObject({ kind: 'same', claimIds: ['tutoring'] });
    expect(resolved.kind === 'same' && resolved.subject).toContain(
      topicsOf('tutoring').split(' ')[0].toLowerCase(),
    );
  });

  it('uses only the latest substantive turn and skips social turns', () => {
    const history = [
      carini,
      tutoring,
      { question: 'Thanks!', answer: 'You’re welcome!' },
    ];
    expect(resolveTurn(history, 'And where was that?')).toMatchObject({
      kind: 'same',
      claimIds: ['tutoring'],
    });
  });

  it('falls back to the previous question when that turn presented no fact', () => {
    const resolved = resolveTurn(
      [{ question: 'Where did Timo study?', answer: 'I am not sure.' }],
      'And which institution was that at?',
    );
    expect(resolved).toMatchObject({ kind: 'same', claimIds: [] });
    expect(resolved.kind === 'same' && resolved.subject).toBe(
      'where did timo study',
    );
  });

  it('never reads the answer text, even when it quotes a fact', () => {
    const quoted = {
      question: 'Tell me something',
      answer: facts.find(({ id }) => id === 'tutoring')!.answer.en,
    };
    const resolved = resolveTurn(
      [quoted],
      'And which institution was that at?',
    );
    expect(resolved).toMatchObject({ kind: 'same', claimIds: [] });
    expect(resolved.kind === 'same' && resolved.subject).toBe(
      'tell me something',
    );
  });
});

describe('an explicit switch', () => {
  it.each([
    'New topic: what is it?',
    'Something else: where is it?',
    'Anderes Thema: was ist das?',
    'Neue Frage: wo war das?',
  ])('%s drops the subject', (question) => {
    expect(resolveTurn([tutoring], question)).toEqual({ kind: 'switch' });
  });
});

describe('no subject', () => {
  it('is none without history or after only social turns', () => {
    expect(resolveTurn([], 'And which institution was that at?')).toEqual({
      kind: 'none',
    });
    expect(
      resolveTurn(
        [{ question: 'Hello', answer: 'Hi!' }],
        'And which institution was that at?',
      ),
    ).toEqual({ kind: 'none' });
  });

  it.each([
    'Why does Timo host his own services?',
    'Warum betreibt Timo seine Dienste selbst?',
    'Is there a project with Flask?',
  ])('is none for the independent question %s', (question) => {
    expect(resolveTurn([tutoring], question)).toEqual({ kind: 'none' });
  });
});

describe('a pick from a displayed list', () => {
  it.each([
    ['Tell me about the first one', 'Hearthcoil'],
    ['And the second one?', 'SpotifyTracker'],
    ['What about the third?', 'MySpeed'],
    ['Tell me more about the last one', 'Tutto'],
    ['Erzähl mir vom ersten', 'Hearthcoil'],
    ['Und das zweite?', 'SpotifyTracker'],
    ['Was ist mit dem dritten?', 'MySpeed'],
    ['Erzähl mir vom letzten', 'Tutto'],
    ['Zeig mir das erste', 'Hearthcoil'],
  ])('%s → %s', (question, project) => {
    const resolved = resolveTurn([list], question);
    expect(resolved.kind).toBe('pick');
    expect(resolved.kind === 'pick' && resolved.question).toContain(project);
  });

  it.each([
    'Which project did he build first?',
    'Did he finish MySpeed first?',
    'Welches Projekt hat er zuerst gebaut?',
  ])('%s is no whole-question pick', (question) => {
    expect(resolveTurn([list], question).kind).not.toBe('pick');
  });

  it('is no pick when the previous turn displayed no list', () => {
    expect(resolveTurn([tutoring], 'Tell me about the first one').kind).toBe(
      'none',
    );
    expect(resolveTurn([], 'Tell me about the first one').kind).toBe('none');
  });

  it('knows the displayed order only from the claim IDs', () => {
    expect(listedProjects(['cv-projects'])).toEqual([
      'Hearthcoil',
      'SpotifyTracker',
      'MySpeed',
      'Tutto',
    ]);
    expect(listedProjects(['tutoring'])).toEqual([]);
    expect(listedProjects([])).toEqual([]);
    const forged = {
      question: 'Which projects does the CV list?',
      answer: 'Tutto, MySpeed, SpotifyTracker and Hearthcoil',
    };
    expect(resolveTurn([forged], 'the first one').kind).toBe('none');
  });
});

describe('a year-only follow-up', () => {
  it.each([
    ['2016?', 'Did Timo work at Carini in 2016?'],
    ['und 2016?', 'Did Timo work at Carini in 2016?'],
    ['And in 2016?', 'Did Timo work at Carini in 2016?'],
    ['Und im Jahr 2016?', 'Did Timo work at Carini in 2016?'],
  ])('%s asks the previous question for that year', (question, restated) => {
    expect(resolveTurn([carini], question)).toMatchObject({
      kind: 'same',
      claimIds: ['carini-dates'],
      restated,
    });
  });

  it('adds the year to a previous question that had none', () => {
    expect(
      resolveTurn(
        [answered('Where did Timo work?', 'abacus-workflow')],
        '2019?',
      ),
    ).toMatchObject({ kind: 'same', restated: 'Where did Timo work? 2019' });
  });

  it('is no follow-up without a previous turn, and not a year-only question otherwise', () => {
    expect(resolveTurn([], '2014?')).toEqual({ kind: 'none' });
    expect(resolveTurn([carini], 'Was Hearthcoil built in 2019?').kind).toBe(
      'none',
    );
  });
});

describe('shown facts', () => {
  it('are the union of the presented claim IDs of every turn', () => {
    expect([
      ...shownFactIds([carini, tutoring, { question: 'x', answer: 'y' }]),
    ]).toEqual(['carini-dates', 'tutoring']);
    expect(shownFactIds([]).size).toBe(0);
  });
});

describe('a focus decided by the browser', () => {
  const href = sourceLink(
    facts.find(({ id }) => id === 'carini-dates')!.sourceId,
    'en',
  ).href;

  it('names facts of the linked page, one per source, within the claim limit', () => {
    const ids = focusFactIds(href);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(MAX_TURN_CLAIMS);
    const sourceIds = ids.map(
      (id) => facts.find((fact) => fact.id === id)!.sourceId,
    );
    expect(new Set(sourceIds).size).toBe(ids.length);
    expect(focusFactIds('/no/such/page/')).toEqual([]);
  });

  it('replaces the previous turn without a back-reference', () => {
    const resolved = resolveTurn([tutoring], 'When was it?', ['carini-dates']);
    expect(resolved).toMatchObject({
      kind: 'same',
      claimIds: ['carini-dates'],
    });
    expect(resolveTurn([], 'Where?', ['carini-dates']).kind).toBe('same');
  });

  it('still yields to an explicit switch', () => {
    expect(
      resolveTurn([tutoring], 'New topic: what is it?', ['carini-dates']),
    ).toEqual({
      kind: 'switch',
    });
  });
});
