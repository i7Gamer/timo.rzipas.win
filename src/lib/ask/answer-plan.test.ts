import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import { facts, sourcePage } from './catalog';
import { setupAskWork } from './browser';

const EN: Locale = 'en';
const DE: Locale = 'de';
const SPOKEN = 'portfolio-spoken-languages';
const PROJECT_FACTS = ['spotify-rewrite', 'myspeed-fork', 'tutto-modes'];
const fact = (id: string) => facts.find((entry) => entry.id === id)!;
const files = (...codes: Locale[]) => codes.map((code) => CV_DOWNLOADS[code]);
const HTTP_UNAVAILABLE = 503;
const HTTP_OK = 200;
const OFFLINE = 'Offline.';

type Mode = 'index' | 'local';

/**
 * A built chat: what a visitor sees (links, text, buttons) and the gateway
 * calls. `indexStatus` is read on every index fetch, so a test can take the
 * content index down and bring it back.
 */
function chat(
  lang: Locale,
  mode: Mode,
  indexStatus: () => number = () => HTTP_OK,
) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  const pages = [
    ...new Set(
      facts
        .map(({ sourceId }) => sourcePage(sourceId))
        .filter((href) => href.endsWith('/')),
    ),
  ].map((href) => ({ href, title: href, overview: [], sections: [] }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return indexStatus() === HTTP_OK
          ? Response.json({ locale: lang, pages })
          : new Response(null, { status: indexStatus() });
      gateway.push(url);
      return new Response(null, { status: HTTP_UNAVAILABLE });
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = lang;
  window.document.body.innerHTML = `<section data-mode="${mode}" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea></textarea><button type="submit">Ask</button><p data-ask-validation></p></form></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  const messages = {
    wait: '…',
    offline: OFFLINE,
    retry: 'Retry',
    length: 'Too long.',
    topic: 'Talking about {subject}',
    speakerYou: 'You',
    speakerAsk: 'Ask',
  };
  panel.dataset.messages = JSON.stringify(messages);
  panel.dataset.askOtherMessages = JSON.stringify(messages);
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
    const reply = panel.querySelectorAll('[data-ask-reply]')[before]!;
    return {
      text: reply.textContent ?? '',
      hrefs: [...reply.querySelectorAll('a[download]')].map((link) =>
        link.getAttribute('href'),
      ),
      retry: panel.querySelector('[data-ask-retry]') as HTMLElement | null,
    };
  };
  return { window, ask, gateway, panel };
}

const modes: Mode[] = ['index', 'local'];

type Expected = {
  files: Locale[];
  facts: string[];
  absent?: string[];
  note?: RegExp;
  /** Not a reviewed fact: local mode may ask the model, never a file action. */
  model?: boolean;
};

// One row per review case, in both languages: the exact files, the exact
// facts and the number of model calls. A file action never calls a model.
const cvCases: readonly (readonly [string, Locale, Expected])[] = [
  [
    "Don't send me your CV. Which languages do you speak?",
    EN,
    { files: [], facts: [SPOKEN] },
  ],
  [
    'Schick mir deinen Lebenslauf nicht. Welche Sprachen sprichst du?',
    DE,
    { files: [], facts: [SPOKEN] },
  ],
  ['I want to download your CV', EN, { files: [EN, DE], facts: [] }],
  [
    'Ich möchte deinen Lebenslauf herunterladen',
    DE,
    { files: [DE, EN], facts: [] },
  ],
  ['Which projects are on your CV?', EN, { files: [], facts: PROJECT_FACTS }],
  [
    'Welche Projekte stehen in deinem Lebenslauf?',
    DE,
    { files: [], facts: PROJECT_FACTS },
  ],
  [
    'Send me the CV in both languages',
    EN,
    { files: [EN, DE], facts: [], absent: [SPOKEN] },
  ],
  [
    'Schick mir den Lebenslauf in beiden Sprachen',
    DE,
    { files: [EN, DE], facts: [], absent: [SPOKEN] },
  ],
  [
    'Send me the CV in French',
    EN,
    { files: [], facts: [], note: /English and German only/ },
  ],
  [
    'Schick mir den Lebenslauf auf Französisch',
    DE,
    { files: [], facts: [], note: /nur auf Englisch und Deutsch/ },
  ],
  [
    'In which language was the CV originally written?',
    EN,
    { files: [], facts: [], absent: [SPOKEN], model: true },
  ],
  [
    'In welcher Sprache wurde der Lebenslauf ursprünglich geschrieben?',
    DE,
    { files: [], facts: [], absent: [SPOKEN], model: true },
  ],
  [
    'Give me the German CV and tell me which languages are in it',
    EN,
    { files: [DE], facts: [SPOKEN] },
  ],
  [
    'Gib mir den deutschen Lebenslauf und sag mir, welche Sprachen darin stehen',
    DE,
    { files: [DE], facts: [SPOKEN] },
  ],
];

describe('the CV intents, in both languages and every mode', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(
    modes.flatMap((mode) =>
      cvCases.map(
        ([question, page, expected]) =>
          [mode, question, page, expected] as const,
      ),
    ),
  )('%s: %s', async (mode, question, page, expected) => {
    const { window, ask, gateway } = chat(page, mode);
    try {
      const reply = await ask(question);
      expect(reply.hrefs).toEqual(files(...expected.files));
      for (const id of expected.facts)
        expect(reply.text).toContain(fact(id).answer[page]);
      for (const id of expected.absent ?? [])
        expect(reply.text).not.toContain(fact(id).answer[page]);
      if (expected.note) expect(reply.text).toMatch(expected.note);
      // Reviewed facts and file actions never reach the model.
      if (!expected.model || mode === 'index') expect(gateway).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('an unavailable content index is not an absent fact', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['Which projects are on your CV?', EN],
    ['Welche Projekte stehen in deinem Lebenslauf?', DE],
  ] as const)(
    '%s: unavailable, retry, then answered',
    async (question, page) => {
      let status = HTTP_OK;
      const { window, ask } = chat(page, 'index', () => status);
      try {
        const healthy = await ask(question);
        expect(healthy.text).not.toBe(OFFLINE);
        status = HTTP_UNAVAILABLE;
        const down = await ask(question);
        expect(down.text).toBe(OFFLINE);
        expect(down.retry).not.toBeNull();
        status = HTTP_OK;
        down.retry!.click();
        await vi.waitFor(() =>
          expect(
            [...window.document.querySelectorAll('[data-ask-reply]')].pop()
              ?.textContent,
          ).toBe(healthy.text),
        );
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('a fact that is really absent is still a real no-match', async () => {
    const { window, ask } = chat(EN, 'index');
    try {
      const reply = await ask(
        'What is the airspeed velocity of an unladen swallow?',
      );
      expect(reply.text).not.toBe(OFFLINE);
      expect(reply.retry).toBeNull();
    } finally {
      await window.happyDOM.close();
    }
  });
});

const TUTTO_MODES = 'tutto-modes';
const CARINI = 'carini-document-view';

describe('a verdict covers the relation asked, in every path', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(
    modes.flatMap((mode) =>
      (
        [
          ['Which multiplayer modes in Tutto require a subscription?', EN],
          ['Welche Mehrspielermodi in Tutto erfordern ein Abo?', DE],
        ] as const
      ).map(([question, page]) => [mode, question, page] as const),
    ),
  )(
    '%s: %s is not answered with the mode list',
    async (mode, question, page) => {
      const { window, ask, gateway } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.text).not.toContain(fact(TUTTO_MODES).answer[page]);
        if (mode === 'index') expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['Which multiplayer modes does Tutto have?', EN],
    ['Welche Mehrspielermodi hat Tutto?', DE],
  ] as const)('%s: the reviewed list still answers', async (question, page) => {
    const { window, ask, gateway } = chat(page, 'index');
    try {
      const reply = await ask(question);
      expect(reply.text).toContain(fact(TUTTO_MODES).answer[page]);
      expect(gateway).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it.each([
    ['Why does the hosting for this website include backups?', EN],
    ['Warum enthält das Hosting dieser Website Backups?', DE],
  ] as const)(
    '%s: no unrelated fact follows "When was that?"',
    async (question, page) => {
      const { window, ask } = chat(page, 'index');
      try {
        await ask(question);
        const reply = await ask(
          page === EN ? 'When was that?' : 'Wann war das?',
        );
        expect(reply.text).not.toContain(fact(CARINI).answer[page]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
