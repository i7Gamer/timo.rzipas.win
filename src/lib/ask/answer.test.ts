import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_FORMAT,
  buildMessages,
  createAnswer,
  parseDecision,
  systemPrompt,
} from '../../../services/ask/answer';
import { CONTEXT_TOKENS } from '../../../services/ask/model';
import {
  factById,
  facts,
  MAX_FACTS,
  MAX_HISTORY_TURNS,
  MAX_QUESTION,
} from './catalog';

const LOCALES = ['en', 'de'] as const;
/**
 * With Gemma 4 E4B's tokenizer the catalogue has 4.4 (English) and 4.2
 * (German) characters per token; 3.5 leaves a margin.
 */
const CHARACTERS_PER_TOKEN = 3.5;
const signal = new AbortController().signal;

describe('the prompt', () => {
  it.each(LOCALES)('shows every fact once by id (%s)', (locale) => {
    const lines = systemPrompt(locale).split('\n');
    for (const { id, answer } of facts)
      expect(
        lines.filter((line) => line === `${id}: ${answer[locale]}`),
      ).toHaveLength(1);
  });

  it.each(LOCALES)(
    'fits the context with the longest conversation (%s)',
    (locale) => {
      const longest = [...facts]
        .sort((a, b) => b.answer[locale].length - a.answer[locale].length)
        .slice(0, MAX_FACTS)
        .map(({ id }) => id);
      const question = 'Donaudampfschiff '.repeat(30).slice(0, MAX_QUESTION);
      const messages = buildMessages(
        question,
        locale,
        Array(MAX_HISTORY_TURNS).fill({ question, factIds: longest }),
      );
      const characters = messages.reduce(
        (sum, { content }) => sum + content.length,
        0,
      );
      expect(characters / CHARACTERS_PER_TOKEN).toBeLessThan(CONTEXT_TOKENS);
    },
  );

  it('starts every request with the same text, so it stays cached', () => {
    const turn = { question: 'What is Tutto?', factIds: [facts[0].id] };
    expect(buildMessages('One?', 'en', [])[0]).toEqual(
      buildMessages('Two?', 'en', [turn])[0],
    );
  });

  it('replays earlier turns as the text the visitor saw', () => {
    const id = 'spotify-overview';
    expect(
      buildMessages('And why?', 'de', [
        { question: 'Was nutzt Flask?', factIds: [id] },
        { question: 'Und Rust?', factIds: [] },
      ]).slice(1),
    ).toEqual([
      { role: 'user', content: 'Was nutzt Flask?' },
      { role: 'assistant', content: factById(id)!.answer.de },
      { role: 'user', content: 'Und Rust?' },
      { role: 'assistant', content: 'Dazu steht hier nichts.' },
      { role: 'user', content: 'And why?' },
    ]);
  });
});

describe('the model’s reply', () => {
  const [first, second, third, fourth] = facts.map(({ id }) => id);

  it.each([
    [{ facts: [first], status: 'answer' }, 'answer', [first]],
    [{ facts: [first, second], status: 'partial' }, 'partial', [first, second]],
    [{ facts: [first, first], status: 'answer' }, 'answer', [first]],
    // No fact means no answer, whatever the label says, and the reverse.
    [{ facts: [], status: 'answer' }, 'unknown', []],
    [{ facts: [], status: 'partial' }, 'unknown', []],
    [{ facts: [first], status: 'unknown' }, 'unknown', []],
  ])('reads %j', (reply, status, chosen) => {
    expect(parseDecision(reply)).toEqual({ status, facts: chosen });
  });

  it.each([
    [null],
    ['text'],
    [{ facts: [first] }],
    [{ facts: first, status: 'answer' }],
    [{ facts: ['invented'], status: 'answer' }],
    [{ facts: [1], status: 'answer' }],
    [{ facts: [first, second, third, fourth], status: 'answer' }],
    [{ facts: [first], status: 'maybe' }],
  ])('refuses %j', (reply) => {
    expect(parseDecision(reply)).toBeNull();
  });

  it('can only name known facts', () => {
    expect(ANSWER_FORMAT.properties.facts.items.enum).toEqual(
      facts.map(({ id }) => id),
    );
  });
});

describe('createAnswer', () => {
  it('asks the model once and passes the signal on', async () => {
    const chat = vi.fn(async () => ({
      facts: ['spotify-overview'],
      status: 'answer',
    }));
    const answer = createAnswer(chat);
    expect(await answer('Which project used Flask?', 'en', [], signal)).toEqual(
      { status: 'answer', facts: ['spotify-overview'] },
    );
    expect(chat).toHaveBeenCalledExactlyOnceWith(
      buildMessages('Which project used Flask?', 'en', []),
      ANSWER_FORMAT,
      signal,
    );
  });

  it('fails on a reply that breaks the contract', async () => {
    const answer = createAnswer(async () => ({ facts: ['invented'] }));
    await expect(answer('x', 'en', [], signal)).rejects.toThrow(
      'Invalid local model response',
    );
  });
});
