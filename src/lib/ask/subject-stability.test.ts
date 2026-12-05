// A follow-up that names no event of its own stays on the subject already in
// scope: it never searches the whole site (and so never lands on another project).
import { describe, expect, it } from 'vitest';
import { normalize } from './catalog';
import { asksDateCheck, asksDetail } from './recorded-details';
import { namesNoEvent } from './requested-attribute';

const vague = (question: string) => {
  const terms = normalize(question);
  return (asksDetail(terms) || asksDateCheck(terms)) && namesNoEvent(terms);
};

describe('a detail follow-up without an event of its own is vague', () => {
  it.each([
    'Was that in 2014?',
    'When was that finished?',
    'When was the project?',
    'When was that?',
    'Was that finished in 2014?',
    'Wann war das Projekt?',
    'Wann entstand das?',
    'Wann war das?',
    'Wann wurde das fertig?',
    'War das 2014?',
  ])('%s', (question) => {
    expect(vague(question)).toBe(true);
  });
});

describe('a detail question that names an event or subject is not vague', () => {
  it.each([
    'When was the Carini project?',
    'Wann war das Carini-Projekt?',
    'What did Timo do in 2014?',
    'When was the document viewer deployed?',
    'Wann wurde der Dokumentenviewer ausgeliefert?',
    'Was Coilwatch built in 2014?',
  ])('%s', (question) => {
    expect(vague(question)).toBe(false);
  });
});
