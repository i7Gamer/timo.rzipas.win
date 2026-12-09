import { describe, expect, it } from 'vitest';
import {
  MAX_CANDIDATES,
  prepareQuestion,
  shortlist,
} from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts } from './catalog';
import type { ChatTurn } from './history.ts';
import { questionClauses, retrievalQueries } from './reviewed-questions';

const ids = (question: string, locale: Locale, history: ChatTurn[] = []) =>
  prepareQuestion(question, locale, history).candidates.map(({ id }) => id);
const rescued = (question: string, locale: Locale) =>
  (prepareQuestion(question, locale).rescuePool ?? []).map(
    ({ query, pool }) => ({ query, pool }),
  );

const BOTH_TURN: ChatTurn = {
  question: 'What are Tutto and Hearthcoil?',
  answer: 'Tutto is a dice game and Hearthcoil is a game.',
  claimIds: ['tutto-modes', 'hearthcoil-game'],
};

describe('one subject per query', () => {
  it('splits a clause naming two subjects, each query keeping the request', () => {
    expect(
      retrievalQueries([
        'how do the player options differ between tutto and hearthcoil',
      ]),
    ).toEqual([
      'how do the player options differ between tutto',
      'how do the player options differ between hearthcoil',
    ]);
  });

  it('keeps one clause naming one subject as it is', () => {
    expect(retrievalQueries(['Which stack does Tutto use?'])).toEqual([]);
  });

  it('treats two sources of one project page as one subject', () => {
    expect(
      retrievalQueries(['Does the SpotifyTracker compare view have tests?']),
    ).toEqual([]);
  });

  it('borrows the earlier subject for a pronoun clause', () => {
    expect(
      retrievalQueries(['Which tests exist for it?'], 'what is tutto')[0],
    ).toBe('Which tests exist for it? tutto');
  });

  it('carries nothing when the earlier turns name two subjects', () => {
    expect(
      retrievalQueries(['Which tests exist for it?'], 'tutto and hearthcoil'),
    ).toEqual([]);
  });

  it('lets a named subject win over the earlier one', () => {
    expect(
      retrievalQueries(
        ['Which tests exist for it at Abacus?'],
        'what is tutto',
      ),
    ).toEqual([]);
  });

  it('gives each clause of a compound question its own query', () => {
    const clauses = questionClauses(
      'What stack does Tutto use, and how does Hearthcoil handle playtests?',
    );
    expect(retrievalQueries(clauses)).toHaveLength(2);
  });
});

describe('two subjects in one clause both reach the pool', () => {
  it.each([
    ['How do the player options differ between Tutto and Hearthcoil?', 'en'],
    [
      'Wie unterscheiden sich die Spielerzahlen bei Tutto und Hearthcoil?',
      'de',
    ],
  ] as const)('%s', (question, locale) => {
    const covered = ids(question, locale);
    expect(covered).toContain('hearthcoil-game');
    // The strict hit covers Hearthcoil; Tutto gets its own rescue clause.
    const clauses = rescued(question, locale);
    const tutto = clauses.find(({ pool }) =>
      pool.some((id) => id.startsWith('tutto-')),
    );
    expect(tutto).toBeDefined();
    expect(tutto?.pool.some((id) => id.startsWith('hearthcoil-'))).toBe(false);
  });

  it('keeps the pool within its limit', () => {
    expect(
      ids(
        'What tests, stack, modes and playtests do Tutto, Hearthcoil, Abacus and SpotifyTracker have?',
        'en',
      ).length,
    ).toBeLessThanOrEqual(MAX_CANDIDATES);
  });

  it('leaves a single-subject question unchanged', () => {
    const question =
      'Which payment method does the Abacus workflow create when it is missing?';
    expect(ids(question, 'en')).toEqual(
      shortlist(question).map(({ id }) => id),
    );
    expect(rescued('How does Tutto sync its rooms?', 'en')).toEqual([]);
  });
});

// A standalone term ("python") gives a strict hit for another subject.
const ABACUS_ANSWER_TURN: ChatTurn = {
  question: 'What did he build for his team lead?',
  answer: facts.find(({ id }) => id === 'abacus-workflow')!.answer.en,
  claimIds: ['abacus-workflow'],
};

describe('a follow-up pronoun adds the earlier subject', () => {
  it.each([
    ['Is python used, and which tests exist for it?', 'en'],
    ['Wird python genutzt, und welche Tests gibt es dafür?', 'de'],
  ] as const)('%s', (question, locale) => {
    const plain = ids(question, locale);
    const carried = ids(question, locale, [ABACUS_ANSWER_TURN]);
    expect(carried).toEqual(expect.arrayContaining(plain.slice(0, 1)));
    expect(carried.slice(0, plain.length - 1)).toEqual(
      plain.slice(0, plain.length - 1),
    );
    expect(carried).toContain('abacus-tests');
    expect(carried.length).toBeLessThanOrEqual(MAX_CANDIDATES);
  });

  it('takes the subject from the presented facts, not the question words', () => {
    const turn: ChatTurn = {
      question: 'Tell me about the Hearthcoil dashboard.',
      answer: ABACUS_ANSWER_TURN.answer,
      claimIds: ABACUS_ANSWER_TURN.claimIds,
    };
    const carried = ids('Is python used, and which tests exist for it?', 'en', [
      turn,
    ]);
    expect(carried).toContain('abacus-tests');
  });

  it('lets a subject named in the follow-up win', () => {
    expect(
      ids('Is python used, and which tests exist for it at Tutto?', 'en', [
        ABACUS_ANSWER_TURN,
      ]),
    ).not.toContain('abacus-tests');
  });

  it('carries nothing when the answer spans two subjects', () => {
    expect(
      ids('Is python used, and which tests exist for it?', 'en', [BOTH_TURN]),
    ).toEqual(ids('Is python used, and which tests exist for it?', 'en'));
  });

  it('never replaces a search without hits', () => {
    expect(
      ids('Which tests exist for it?', 'en', [ABACUS_ANSWER_TURN]),
    ).toEqual([]);
  });
});

describe('a compound clause that only describes its subject is ranked broadly', () => {
  it('offers all public facts for the uncovered clause', () => {
    const clauses = rescued(
      'Is python used, and what keeps visitors seeing the right language?',
      'en',
    );
    expect(
      clauses.some(({ pool }) =>
        pool.includes('portfolio-website-architecture'),
      ),
    ).toBe(true);
  });
});
