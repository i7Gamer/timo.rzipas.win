import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import { planQuestion } from './clause-plan';
import { cvRequest } from './cv-download';
import { setupAskWork } from './browser';

const EN: Locale = 'en';
const DE: Locale = 'de';

// Per clause: a file, a fact on the CV, or an open clause. The document
// languages asked for (and excluded) are the files', not the reply's.
const fileOnly: readonly [string, Locale, Locale[]][] = [
  ['Send me your CV', EN, [EN, DE]],
  ['Can you send me your CV?', DE, [DE, EN]],
  ['Kannst du mir deinen Lebenslauf schicken?', EN, [EN, DE]],
  ['Kannst du mir deinen Lebenslauf schicken?', DE, [DE, EN]],
  ['Where is the German CV?', EN, [DE]],
  ['Wo ist der englische Lebenslauf?', DE, [EN]],
  ['Is there a PDF of your English CV?', EN, [EN]],
  ['Gibt es ein PDF von deinem deutschen Lebenslauf?', DE, [DE]],
  ['Download only the English CV, not the German one', EN, [EN]],
  ['Download only the German CV, not the English one', EN, [DE]],
  [
    'Lade nur den englischen Lebenslauf herunter, nicht den deutschen',
    DE,
    [EN],
  ],
  [
    'Lade nur den deutschen Lebenslauf herunter, nicht den englischen',
    DE,
    [DE],
  ],
  ['Send me the English CV, not the German', DE, [EN]],
  ['Download the CV in English and German', EN, [EN, DE]],
  ['Download both CVs', EN, [EN, DE]],
];

const factOnCv = [
  'What is the English level on the CV?',
  'English level from the CV',
  'Zeig mir Timos Englischniveau im deutschen Lebenslauf',
  'Which languages are listed on the CV?',
  'Welche Sprachen stehen im Lebenslauf?',
  'What does the German CV say about Abacus?',
  'Summarise the CV',
  'Tell me about his education',
  'CV download',
  'cv',
  'Does he speak German?',
  'Do you have a CV?',
];

const mixed: readonly [string, Locale, Locale[], RegExp][] = [
  ['Send the German CV and tell me what you do at Abacus', EN, [DE], /abacus/i],
  [
    'Gib mir den deutschen Lebenslauf und zeig mir Timos Aufgaben bei Abacus',
    DE,
    [DE],
    /abacus/i,
  ],
  [
    'Download the English CV. What does Timo do at Abacus?',
    EN,
    [EN],
    /abacus/i,
  ],
];

describe('cvRequest plans files and facts per clause', () => {
  it.each(fileOnly)('file only: %s (%s)', (question, page, documents) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toBeUndefined();
  });

  it.each(factOnCv)('fact, no file: %s', (question) => {
    expect(cvRequest(question, EN)).toBeNull();
  });

  it.each(mixed)('mixed: %s', (question, page, documents, fact) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toMatch(fact);
    expect(request?.fact).not.toMatch(/cv|lebenslauf/i);
  });

  it('keeps the document language apart from the reply language', () => {
    const plan = planQuestion(
      'Lade nur den englischen Lebenslauf herunter, nicht den deutschen',
      DE,
    );
    expect(plan.replyLocale).toBe(DE);
    expect(plan.documents).toEqual([EN]);
  });

  it('a mixed plan carries the fact clause and the files', () => {
    const plan = planQuestion(
      'Send the German CV and tell me what you do at Abacus',
      EN,
    );
    expect(plan.action).toBe('fact');
    expect(plan.documents).toEqual([DE]);
    expect(plan.factQuestion).toMatch(/abacus/i);
  });
});

function chat(lang: Locale) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return Response.json({ locale: lang, pages: [] });
      gateway.push(url);
      return new Response(null, { status: 503 });
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = lang;
  window.document.body.innerHTML = `<section data-mode="local" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea aria-describedby="hint"></textarea><button type="submit">Ask</button><p data-ask-validation></p></form><button type="button" data-ask-reset>New</button></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  panel.dataset.messages = JSON.stringify({
    wait: '…',
    offline: 'Offline.',
    length: 'Too long.',
    topic: 'Talking about {subject}',
    speakerYou: 'You',
    speakerAsk: 'Ask',
  });
  panel.dataset.askOtherMessages = JSON.stringify({
    wait: '…',
    offline: 'Offline.',
    length: 'Zu lang.',
    topic: 'Gespräch über {subject}',
    speakerYou: 'Du',
    speakerAsk: 'Fragen',
  });
  setupAskWork(panel);
  const ask = async (question: string) => {
    const before = panel.querySelectorAll('[data-ask-reply]').length;
    panel.querySelector('textarea')!.value = question;
    panel
      .querySelector('form')!
      .dispatchEvent(new window.Event('submit') as unknown as Event);
    await vi.waitFor(() =>
      expect(panel.querySelectorAll('[data-ask-reply]')).toHaveLength(
        before + 1,
      ),
    );
    await vi.waitFor(() =>
      expect(panel.querySelector('button')!.disabled).toBe(false),
    );
    return panel.querySelectorAll('[data-ask-reply]')[before]!;
  };
  const hrefs = (reply: Element) =>
    [...reply.querySelectorAll('a[download]')].map((link) =>
      link.getAttribute('href'),
    );
  return { window, ask, hrefs, gateway };
}

describe('the chat renders what each clause asked for', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(fileOnly)(
    'files only, no gateway call: %s (%s)',
    async (question, page, documents) => {
      const { window, ask, hrefs, gateway } = chat(page);
      try {
        const reply = await ask(question);
        expect(hrefs(reply)).toEqual(
          documents.map((file) => CV_DOWNLOADS[file]),
        );
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(mixed)(
    'mixed turn renders the file and goes on for the fact: %s',
    async (question, page, documents) => {
      const { window, ask, hrefs, gateway } = chat(page);
      try {
        const reply = await ask(question);
        expect(hrefs(reply)).toEqual(
          documents.map((file) => CV_DOWNLOADS[file]),
        );
        // The fact clause still went the ordinary way (and failed offline here).
        expect(gateway).toEqual(['/api/ask']);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(factOnCv.slice(0, 5))(
    'a fact on the CV has no file links: %s',
    async (question) => {
      const { window, ask, hrefs } = chat(EN);
      try {
        expect(hrefs(await ask(question))).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
