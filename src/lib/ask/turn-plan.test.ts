import { describe, expect, it } from 'vitest';
import { examples } from './catalog';
import type { ChatTurn } from './history';
import type { SiteSubject } from './site-content';
import { planTurn } from './turn-plan';

type Turn = ChatTurn & { subjects: SiteSubject[] };
const turn = (
  question: string,
  answer: string,
  claimIds: string[] = [],
  subjects: SiteSubject[] = [],
): Turn => ({ question, answer, claimIds, subjects });
const tutto = { href: '/projects/tutto/', label: 'Tutto' };
const plan = (
  transcript: Turn[],
  line: string,
  extra: Partial<Parameters<typeof planTurn<Turn>>[0]> = {},
) => planTurn<Turn>({ transcript, line, spokenQuestion: line, ...extra });

describe('planning a submitted turn', () => {
  it('answers a clicked or typed choice by its ids', () => {
    const choice = {
      id: 'c1',
      label: 'The CV',
      names: ['cv'],
      ids: ['carini-dates'],
    };
    expect(
      plan([], 'The CV', { offeredChoices: [choice], clickedChoice: choice }),
    ).toEqual({ kind: 'choices', ids: ['carini-dates'] });
    expect(plan([], 'cv', { offeredChoices: [choice] }).kind).toBe('choices');
    expect(
      plan([], 'Something else', { offeredChoices: [choice] }).kind,
    ).not.toBe('choices');
  });

  it('recalls an earlier answer of this chat', () => {
    const first = turn('Who is Timo?', 'A developer.');
    const planned = plan([first], 'What was your first answer?');
    expect(planned).toMatchObject({
      kind: 'recall',
      recalled: { field: 'answer', turn: first },
    });
  });

  it('returns to an earlier topic, or asks about it when it was never answered', () => {
    const earlier = turn('What is Tutto?', 'A dice game.', [], [tutto]);
    expect(plan([earlier], 'Go back to Tutto')).toMatchObject({
      kind: 'earlier',
      turn: earlier,
    });
    expect(plan([earlier], 'Go back to Tutto: who made it?')).toMatchObject({
      kind: 'ask',
      question: 'who made it?',
      earlier,
    });
    expect(plan([], 'Go back to Tutto: who made it?')).toMatchObject({
      kind: 'ask',
      question: 'who made it? (Tutto)',
      earlier: undefined,
    });
  });

  it('names the exact example question', () => {
    const [{ question }] = examples;
    expect(plan([], question.en).kind).toBe('example');
  });

  it('resolves a list pick and a bare year before everything else', () => {
    const list = turn('Which projects does the CV list?', 'x', ['cv-projects']);
    expect(plan([list], 'the first one')).toMatchObject({
      kind: 'ask',
      rawQuestion: expect.stringContaining('Hearthcoil'),
    });
    const carini = turn('Did Timo work at Carini in 2014?', 'x', [
      'carini-dates',
    ]);
    expect(plan([carini], 'und 2016?')).toMatchObject({
      kind: 'ask',
      question: 'Did Timo work at Carini in 2016?',
    });
  });

  it('lets a chosen pending subject answer the unresolved question', () => {
    const pending = {
      question: 'Who made it?',
      subjects: [tutto, { href: '/projects/', label: 'Projects' }],
    };
    expect(plan([], 'Tutto', { pending })).toMatchObject({
      kind: 'ask',
      chosen: tutto,
      unresolved: 'Who made it?',
      question: 'Who made it?',
      choseSpelling: false,
      projectListChosen: false,
    });
    expect(
      plan([], 'Tutto', { pending: { ...pending, spelling: true } }),
    ).toMatchObject({ choseSpelling: true });
    expect(plan([], 'Projects', { pending })).toMatchObject({
      projectListChosen: true,
      unresolved: undefined,
    });
  });

  it('flags a detail question that names no event', () => {
    expect(plan([], 'Wann war das?')).toMatchObject({ vagueDetail: true });
    expect(plan([], 'What is Tutto?')).toMatchObject({ vagueDetail: false });
  });
});
