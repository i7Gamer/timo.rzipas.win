import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '../../i18n';
import { documentAnswer, facts, type AskResult } from './catalog';
import { setupAskWork } from './browser';

const answerOf = (locale: Locale): AskResult =>
  documentAnswer(
    [facts.find((entry) => entry.id === 'tutoring')!],
    'answer',
    'local',
    locale,
    'fixture',
  );

const ENGLISH_QUESTION = 'Did Timo tutor beginners?';
const GERMAN_QUESTION = 'Hat Timo Anfänger unterrichtet?';
const SWITCH_TO_GERMAN = 'Answer in German';
const SWITCH_TO_ENGLISH = 'Antworte auf Englisch';

/** A chat on a page in the given language, answering from the catalogue. */
async function chat(pageLocale: Locale) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return Response.json({
          locale: url.includes('-de') ? 'de' : 'en',
          pages: [],
        });
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        locale?: Locale;
      };
      return Response.json(answerOf(body.locale ?? pageLocale));
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = pageLocale;
  window.document.body.innerHTML = `<section data-mode="local" data-version="fixture"><div data-ask-result></div><form><textarea></textarea><button type="submit">Ask</button></form><div data-ask-controls hidden><button type="button" data-ask-reset>New chat</button></div></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  panel.dataset.messages = JSON.stringify({ wait: '…', partial: 'Partly.' });
  setupAskWork(panel);
  const count = (selector: string) => panel.querySelectorAll(selector).length;
  const ask = async (question: string) => {
    const before = count('[data-ask-reply]');
    panel.querySelector('textarea')!.value = question;
    panel
      .querySelector('form')!
      .dispatchEvent(new window.Event('submit') as unknown as Event);
    await vi.waitFor(() => {
      const reply = panel.querySelectorAll('[data-ask-reply]')[before];
      expect(reply?.textContent).toBeTruthy();
      expect(reply?.textContent).not.toBe('…');
    });
    return {
      question: panel.querySelectorAll('[data-ask-user]')[before]!,
      reply: panel.querySelectorAll('[data-ask-reply]')[before]!,
    };
  };
  const reset = () =>
    panel
      .querySelector('[data-ask-reset]')!
      .dispatchEvent(new window.Event('click') as unknown as Event);
  return { window, ask, reset, count };
}

describe('reply language and bubble language', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['en', ENGLISH_QUESTION, GERMAN_QUESTION],
    ['de', GERMAN_QUESTION, ENGLISH_QUESTION],
  ] as const)(
    'control: a %s page without a switch tags question and answer with the question language',
    async (page, same, other) => {
      const { window, ask } = await chat(page);
      try {
        const first = await ask(same);
        expect(first.question.getAttribute('lang')).toBe(page);
        expect(first.reply.getAttribute('lang')).toBe(page);
        const second = await ask(other);
        const otherLocale = page === 'en' ? 'de' : 'en';
        expect(second.question.getAttribute('lang')).toBe(otherLocale);
        expect(second.reply.getAttribute('lang')).toBe(otherLocale);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['en', SWITCH_TO_GERMAN, 'de', ENGLISH_QUESTION, 'en'],
    ['de', SWITCH_TO_ENGLISH, 'en', GERMAN_QUESTION, 'de'],
  ] as const)(
    'a %s page switched with %j tags the question by its own language and the answer by the reply language',
    async (page, command, replyLang, question, questionLang) => {
      const { window, ask } = await chat(page);
      try {
        const switched = await ask(command);
        expect(switched.question.getAttribute('lang')).toBe(page);
        expect(switched.reply.getAttribute('lang')).toBe(replyLang);
        const turn = await ask(question);
        expect(turn.question.getAttribute('lang')).toBe(questionLang);
        expect(turn.reply.getAttribute('lang')).toBe(replyLang);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['en', SWITCH_TO_GERMAN, ENGLISH_QUESTION],
    ['de', SWITCH_TO_ENGLISH, GERMAN_QUESTION],
  ] as const)(
    'a new conversation on a %s page forgets %j',
    async (page, command, pageQuestion) => {
      const { window, ask, reset, count } = await chat(page);
      try {
        await ask(command);
        reset();
        expect(count('[data-ask-reply]')).toBe(0);
        const turn = await ask(pageQuestion);
        expect(turn.reply.getAttribute('lang')).toBe(page);
        expect(turn.question.getAttribute('lang')).toBe(page);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['en', SWITCH_TO_GERMAN, 'What was my first question?', 'de'],
    ['de', SWITCH_TO_ENGLISH, 'Was war meine erste Frage?', 'en'],
  ] as const)(
    'a recalled question keeps its own language on a %s page after %j',
    async (page, command, recall, replyLang) => {
      const { window, ask } = await chat(page);
      try {
        await ask(command);
        const recalled = await ask(recall);
        expect(recalled.reply.textContent).toContain(command);
        // The recalled text is the command, written in the page language.
        expect(recalled.reply.getAttribute('lang')).toBe(page);
        expect(recalled.question.getAttribute('lang')).toBe(page);
        expect(replyLang).not.toBe(page);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
