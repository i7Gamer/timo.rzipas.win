import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '../../i18n';
import { documentAnswer, facts, type AskResult } from './catalog';
import { CV_DOWNLOADS } from '../../data/cv';
import { setupAskWork } from './browser';

const TUTTO_FACT = 'tutto-modes';
const MYSPEED_FACT = 'myspeed-fork';
const CV_HREFS = Object.values(CV_DOWNLOADS).sort();
const CONTENT_PREFIX = '/ask-content-';
const answerOf = (id: string, locale: Locale): AskResult =>
  documentAnswer(
    [facts.find((entry) => entry.id === id)!],
    'answer',
    'local',
    locale,
    'fixture',
  );

/** A chat on a page in the given language; the gateway answers by project. */
async function chat(pageLocale: Locale) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  const indexes: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith(CONTENT_PREFIX)) {
        indexes.push(url);
        return Response.json({
          locale: url.includes('-de') ? 'de' : 'en',
          pages: [],
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        question: string;
        locale?: Locale;
      };
      gateway.push(body.question);
      const id = /myspeed/i.test(body.question) ? MYSPEED_FACT : TUTTO_FACT;
      return Response.json(answerOf(id, body.locale ?? pageLocale));
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = pageLocale;
  window.document.body.innerHTML = `<section data-mode="local" data-version="fixture"><div data-ask-result></div><form><p data-ask-topic hidden></p><textarea></textarea><button type="submit">Ask</button></form></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  panel.dataset.messages = JSON.stringify({
    wait: '…',
    partial: 'Partly.',
    topic: 'Topic: {subject}',
  });
  setupAskWork(panel);
  const ask = async (question: string) => {
    const before = panel.querySelectorAll('[data-ask-reply]').length;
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
  const files = (reply: Element) =>
    [...reply.querySelectorAll('a[download]')].map((link) =>
      link.getAttribute('href'),
    );
  const topic = () =>
    panel.querySelector('[data-ask-topic]')!.textContent ?? '';
  return { window, ask, gateway, indexes, files, topic };
}

describe('German openings are German before the English heuristic', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['en', 'Was ist MySpeed?'],
    ['de', 'Was ist MySpeed?'],
    ['en', 'Was sind die Projekte? MySpeed'],
    ['de', 'Was war MySpeed?'],
    ['en', 'Was waren die Aufgaben bei Abacus?'],
    ['en', 'Wie heißt das Projekt MySpeed?'],
    ['en', 'Wer ist Timo?'],
  ] as const)(
    'a %s page tags %j German and reads the German index',
    async (page, question) => {
      const { window, ask, indexes } = await chat(page);
      try {
        const turn = await ask(question);
        expect(turn.question.getAttribute('lang')).toBe('de');
        expect(turn.reply.getAttribute('lang')).toBe('de');
        expect(indexes.at(-1)).toContain('-de');
        if (page === 'de')
          expect(indexes.some((url) => url.includes('-en'))).toBe(false);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    'Was MySpeed developed by Timo?',
    'Was MySpeed a project he developed?',
  ])('control: %j stays English', async (question) => {
    const { window, ask } = await chat('en');
    try {
      const turn = await ask(question);
      expect(turn.question.getAttribute('lang')).toBe('en');
      expect(turn.reply.getAttribute('lang')).toBe('en');
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('going back to a topic replays what the answer presented', () => {
  afterEach(() => vi.unstubAllGlobals());

  const MIXED = {
    en: [
      'What is Tutto? Please also send me your CV.',
      'What is MySpeed?',
      'Back to Tutto',
      'The German one please',
      'What was your first answer?',
    ],
    de: [
      'Was ist Tutto? Schick mir bitte auch deinen Lebenslauf.',
      'Was ist MySpeed?',
      'Zurück zu Tutto',
      'Die englische bitte',
      'Was war deine erste Antwort?',
    ],
  } as const;

  it.each(['en', 'de'] as const)(
    'on a %s page the topic keeps both files, language and citation',
    async (page) => {
      const [first, other, back] = MIXED[page];
      const { window, ask, files } = await chat(page);
      try {
        const original = await ask(first);
        expect(files(original.reply).sort()).toEqual(CV_HREFS);
        await ask(other);
        const restored = await ask(back);
        expect(files(restored.reply).sort()).toEqual(CV_HREFS);
        expect(restored.reply.getAttribute('lang')).toBe(
          original.reply.getAttribute('lang'),
        );
        expect(
          restored.reply.querySelectorAll('a:not([download])').length,
        ).toBe(original.reply.querySelectorAll('a:not([download])').length);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['en', 'topic'],
    ['de', 'topic'],
    ['en', 'first answer'],
    ['de', 'first answer'],
  ] as const)(
    'on a %s page the edition pick after the %s replay makes no gateway call',
    async (page, kind) => {
      const [first, other, back, pick, firstAnswer] = MIXED[page];
      const { window, ask, gateway, files } = await chat(page);
      try {
        await ask(first);
        if (kind === 'topic') {
          await ask(other);
          await ask(back);
        } else await ask(firstAnswer);
        const calls = gateway.length;
        const picked = await ask(pick);
        expect(gateway.length).toBe(calls);
        expect(files(picked.reply)).toHaveLength(2);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page a factual follow-up after going back still resolves to Tutto',
    async (page) => {
      const [first, other, back] = MIXED[page];
      const { window, ask, topic } = await chat(page);
      try {
        await ask(first);
        await ask(other);
        expect(topic()).toMatch(/myspeed/i);
        await ask(back);
        // The topic line names the restored subject, not MySpeed.
        expect(topic()).toMatch(/tutto/i);
        expect(topic()).not.toMatch(/myspeed/i);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
