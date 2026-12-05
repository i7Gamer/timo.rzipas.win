import { describe, expect, it } from 'vitest';
import { normalize } from './catalog';
import { namesUnrecordedScope } from './requested-attribute';

const VOCABULARY = ['python', 'flask', 'sqlite', 'timo', 'stadler'];
const unrecorded = (question: string) =>
  namesUnrecordedScope(normalize(question), VOCABULARY);

describe('coordinated scopes', () => {
  it.each([
    'Has Timo worked with Python and Rust?',
    'Has Timo worked with Rust and Python?',
    'Has Timo worked with Python sowie Rust?',
    'Hat Timo mit Python oder Rust gearbeitet?',
    'Has Timo worked with Flask and Python as well as Rust?',
    'Hat Timo mit Python und Rust gebaut?',
  ])('finds the unrecorded member of %j', (question) => {
    expect(unrecorded(question)).toBe(true);
  });

  it.each([
    'Has Timo worked with Python?',
    'Has Timo worked with Python and Flask?',
    'Has Timo worked with Python and then Flask?',
    'Has Timo worked with Python at Stadler?',
    'Hat Timo Erfahrung mit Flask sowie Python?',
    'Is Timo familiar with Python?',
  ])('keeps %j covered when every member is recorded', (question) => {
    expect(unrecorded(question)).toBe(false);
  });

  it.each([
    'Could my kids use it?',
    'Is it suitable for beginners?',
    'Ist das für Familien geeignet?',
    'Is it age appropriate?',
  ])('treats %j as an audience scope', (question) => {
    expect(unrecorded(question)).toBe(true);
  });
});
