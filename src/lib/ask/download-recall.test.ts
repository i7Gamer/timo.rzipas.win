import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import { facts, sourcePage } from './catalog';
import { setupAskWork } from './browser';
import { recallChat } from './history';

const EN: Locale = 'en';
const DE: Locale = 'de';

const pages = [
  ...new Set(
    facts
      .map(({ sourceId }) => sourcePage(sourceId))
      .filter((href) => href.endsWith('/')),
  ),
].map((href) => ({ href, title: href, overview: [], sections: [] }));

function chat(lang: Locale, mode: 'index' | 'local' = 'index') {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return Response.json({ locale: lang, pages });
      gateway.push(url);
      return new Response(null, { status: 503 });
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = lang;
  window.document.body.innerHTML = `<section data-mode="${mode}" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea aria-describedby="hint"></textarea><button type="submit">Ask</button><p data-ask-validation></p></form><button type="button" data-ask-reset>New</button></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  const other = {
    wait: '…',
    offline: 'Offline.',
    length: 'Too long.',
    topic: 'Talking about {subject}',
    speakerYou: 'You',
    speakerAsk: 'Ask',
  };
  panel.dataset.messages = JSON.stringify(other);
  panel.dataset.askOtherMessages = JSON.stringify(other);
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

// Every approved-download turn records the files it showed, so a recall keeps
// them and a language switch resolves against them, whichever renderer drew
// the links.
const sequences: readonly [Locale, string, string, string][] = [
  [
    EN,
    'Can I download your CV?',
    'What was your last answer?',
    'And in German?',
  ],
  [
    DE,
    'Kann ich deinen Lebenslauf herunterladen?',
    'Was war deine letzte Antwort?',
    'Und auf Englisch?',
  ],
];

describe('an indexed download answer is recalled and switched like any other', () => {
  afterEach(() => vi.unstubAllGlobals());

  const cases = (['index', 'local'] as const).flatMap((mode) =>
    sequences.map(([lang, ...rest]) => [mode, lang, ...rest] as const),
  );
  it.each(cases)('%s %s: %s', async (mode, lang, first, recall, switchTo) => {
    const { window, ask, hrefs, gateway } = chat(lang, mode);
    try {
      const offered = hrefs(await ask(first));
      expect(offered.length).toBeGreaterThan(0);
      const afterFirst = gateway.length;
      expect(hrefs(await ask(recall))).toEqual(offered);
      const target = lang === 'en' ? 'de' : 'en';
      expect(hrefs(await ask(switchTo))).toEqual([CV_DOWNLOADS[target]]);
      expect(gateway).toHaveLength(afterFirst);
    } finally {
      await window.happyDOM.close();
    }
  });
});

const turns = [
  { question: 'q', answer: 'a', subjects: [], documents: [] as Locale[] },
];

// Ordinary recall phrasings are a local action, never a gateway call.
describe('recall paraphrases', () => {
  it.each([
    'Wie lautete deine letzte Antwort?',
    'Was war deine letzte Antwort',
    'Was hast du zuletzt geantwortet?',
    'Wiederhole deine letzte Antwort',
    'Kannst du deine letzte Antwort wiederholen?',
    'What was your last answer?',
    'What was your previous answer?',
    'What was the last answer you gave?',
    'Can you repeat your last answer?',
    'Repeat your last answer',
  ])('%s recalls the last answer', (question) => {
    expect(recallChat(question, turns)).toMatchObject({
      field: 'answer',
      turn: turns[0],
    });
  });

  it.each([
    'Wie lautete deine erste Antwort?',
    'Wiederhole deine erste Antwort',
    'What was the first answer you gave?',
    'Can you repeat your first answer?',
  ])('%s recalls the first answer', (question) => {
    expect(recallChat(question, turns)).toMatchObject({
      field: 'answer',
      turn: turns[0],
    });
  });

  it.each([
    'What is your last project?',
    'Wie lautete dein letztes Projekt?',
    'Repeat after me',
  ])('%s is not a recall', (question) => {
    expect(recallChat(question, turns)).toBeNull();
  });

  it.each([
    [EN, 'Give me both CVs as PDF', 'Can you repeat your last answer?'],
    [
      DE,
      'Gib mir beide Lebensläufe als PDF',
      'Wie lautete deine letzte Antwort?',
    ],
  ] as const)(
    '%s: recalls the explicit files with no gateway call',
    async (lang, first, recall) => {
      const { window, ask, hrefs, gateway } = chat(lang);
      try {
        const files = hrefs(await ask(first));
        expect(files).toEqual([CV_DOWNLOADS.en, CV_DOWNLOADS.de]);
        expect(hrefs(await ask(recall))).toEqual(files);
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
