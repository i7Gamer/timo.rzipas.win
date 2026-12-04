import { describe, expect, it } from 'vitest';
import { normalizeCoordinated } from './catalog';
import { namesUnrecordedScope } from './requested-attribute';

const VOCABULARY = ['python', 'flask', 'sqlite', 'timo'];
const unrecorded = (question: string) =>
  namesUnrecordedScope(normalizeCoordinated(question), VOCABULARY);

describe('normalizeCoordinated', () => {
  it.each([
    ['Python & Rust', 'python and rust'],
    ['Python + Rust', 'python and rust'],
    ['Python+Rust', 'python and rust'],
    ['Python/Rust', 'python and rust'],
    ['Python, Rust', 'python and rust'],
    ['Python,Rust', 'python and rust'],
    ['C++ & Rust', 'cpp and rust'],
    ['C# and Rust', 'csharp and rust'],
    ['F# & Rust', 'fsharp and rust'],
  ])('joins %j as %j', (question, expected) => {
    expect(normalizeCoordinated(question)).toBe(expected);
  });

  it.each(['What is 3+3?', 'Is it open source?'])(
    'leaves %j as plain normalization',
    (question) => {
      expect(normalizeCoordinated(question)).not.toContain(' and ');
    },
  );
});

describe('technology obligations', () => {
  it.each([
    'Has Timo worked with Python alongside Rust?',
    'Has Timo worked with Rust alongside Python?',
    'Has Timo worked with Python together with Rust?',
    'Is Timo familiar with Python and Rust?',
    'Is Timo proficient in Python & Rust?',
    'Has Timo worked with Python and Ruby on Rails?',
    'Has Timo worked with Python and Spring Boot?',
    'Hat Timo mit Python neben Rust gearbeitet?',
    'Ist Timo vertraut mit Rust und Python?',
    'Kennt sich Timo mit Python und Rust aus?',
    'Kennt sich Timo in Rust aus?',
  ])('finds the unrecorded technology in %j', (question) => {
    expect(unrecorded(question)).toBe(true);
  });

  it.each([
    'Is Timo familiar with Python?',
    'Is Timo familiar with Python & Flask?',
    'Has Timo worked with Python alongside Flask?',
    'Has Timo worked with Python daily?',
    'Has Timo worked with the Python code?',
    'Ist Timo vertraut mit Python und Flask?',
    'Kennt sich Timo mit Python aus?',
    'Hat Timo mit Python neben Flask gearbeitet?',
  ])('keeps %j covered', (question) => {
    expect(unrecorded(question)).toBe(false);
  });
});
