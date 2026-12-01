import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import { documentAnswer, facts, sourcePage, sources } from './catalog';
import { setupAskWork } from './browser';

const EN: Locale = 'en';
const DE: Locale = 'de';
const SPOKEN = 'portfolio-spoken-languages';
const PROJECT_FACTS = ['cv-projects'];
const fact = (id: string) => facts.find((entry) => entry.id === id)!;
const files = (...codes: Locale[]) => codes.map((code) => CV_DOWNLOADS[code]);
const HTTP_UNAVAILABLE = 503;
const HTTP_OK = 200;
const OFFLINE = 'Offline.';
const FIXTURE_VERSION = 'fixture';
/** The gateway abstains: a real model verdict, not an outage. */
const unknownFor = (locale: Locale) => () =>
  documentAnswer([], 'unknown', 'local', locale, FIXTURE_VERSION);
/** Prose a vague "when was that" would match, to expose a wrong page. */
const VAGUE_PROSE =
  'When was that? It was built and deployed at Carini in 2021.';
const PAGE_PROSE = (href: string) =>
  `Fixture prose of the page ${href}.` +
  (href === sources.carini.href ? ` ${VAGUE_PROSE}` : '');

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
  /** What the gateway says; undefined is a 503. */
  gatewayReply: () => object | undefined = () => undefined,
  /** Holds the content index back until it resolves, to cancel mid-request. */
  holdIndex?: Promise<void>,
) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  const pages = [
    ...new Set(
      facts
        .map(({ sourceId }) => sourcePage(sourceId))
        .filter((href) => href.endsWith('/')),
    ),
  ].map((href) => ({
    href,
    title: href,
    // Every page carries prose of its own, so a wrong page is recognisable.
    overview: [PAGE_PROSE(href)],
    sections: [],
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('/ask-content-')) await holdIndex;
      if (url.startsWith('/ask-content-'))
        return indexStatus() === HTTP_OK
          ? Response.json({ locale: lang, pages })
          : new Response(null, { status: indexStatus() });
      gateway.push(url);
      const body = gatewayReply();
      return body
        ? Response.json(body)
        : new Response(null, { status: HTTP_UNAVAILABLE });
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = lang;
  window.document.body.innerHTML = `<div data-ask-window-tools hidden><button type="button" data-ask-collapse></button><button type="button" data-ask-restore></button></div><section data-mode="${mode}" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea></textarea><button type="submit">Ask</button><p data-ask-validation></p></form><div data-ask-controls hidden><button type="button" data-ask-reset>New chat</button></div></section>`;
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
      links: [...reply.querySelectorAll('a')].map((link) =>
        link.getAttribute('href'),
      ),
      retry: panel.querySelector('[data-ask-retry]') as HTMLElement | null,
    };
  };
  const click = (selector: string) =>
    (window.document.querySelector(selector) as unknown as HTMLElement).click();
  return { window, ask, gateway, panel, click };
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
  ['Show me the projects on your CV', EN, { files: [], facts: PROJECT_FACTS }],
  [
    'Zeig mir die Projekte in deinem Lebenslauf',
    DE,
    { files: [], facts: PROJECT_FACTS },
  ],
  ['I would like the German CV', EN, { files: [DE], facts: [] }],
  ['Ich hätte gern den deutschen Lebenslauf', DE, { files: [DE], facts: [] }],
  ...(
    [
      [
        'Send me the CV in Romansh',
        'Schick mir den Lebenslauf auf Rätoromanisch',
      ],
      ['Send me the CV in Korean', 'Schick mir den Lebenslauf auf Koreanisch'],
      ['Send me the CV in Swedish', 'Schick mir den Lebenslauf auf Schwedisch'],
    ] as const
  ).flatMap(([en, de]): [string, Locale, Expected][] => [
    [en, EN, { files: [], facts: [], note: /English and German only/ }],
    [de, DE, { files: [], facts: [], note: /nur auf Englisch und Deutsch/ }],
  ]),
  [
    "I don't want the CV in German. Please send me the English CV",
    EN,
    { files: [EN], facts: [] },
  ],
  [
    'Ich möchte den Lebenslauf nicht auf Deutsch. Bitte schick mir den englischen Lebenslauf',
    DE,
    { files: [EN], facts: [] },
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
const WEBSITE = 'portfolio-website-architecture';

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

describe('the page fallback stays on the conversation subject', () => {
  afterEach(() => vi.unstubAllGlobals());
  const SITE = sources['portfolio-website'].href;
  const unrelated = PAGE_PROSE(sources.carini.href);
  const cases = [
    ['How is this website hosted?', 'When was that?', EN],
    ['Wie wird diese Website gehostet?', 'Wann war das?', DE],
  ] as const;

  it.each(cases)(
    '%s → %s: never cites the unrelated Carini page',
    async (first, followUp, page) => {
      const { window, ask } = chat(
        page,
        'local',
        () => HTTP_OK,
        unknownFor(page),
      );
      try {
        await ask(first);
        const reply = await ask(followUp);
        expect(reply.text).not.toContain(unrelated);
        expect(reply.text).not.toContain(fact(CARINI).answer[page]);
        expect(reply.links.join(' ')).not.toContain(sources.carini.href);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(cases)(
    '%s → %s: a model unknown is not replaced by an unrelated page (index)',
    async (first, followUp, page) => {
      const { window, ask } = chat(page, 'index');
      try {
        await ask(first);
        const reply = await ask(followUp);
        expect(reply.text).not.toContain(unrelated);
        expect(reply.links.join(' ')).not.toContain(sources.carini.href);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(modes)(
    '%s: "When was it built?" after the hosting question stays on the site',
    async (mode) => {
      const { window, ask } = chat(EN, mode, () => HTTP_OK, unknownFor(EN));
      try {
        await ask('How is this website hosted?');
        const reply = await ask('When was it built?');
        expect(reply.text).not.toContain(PAGE_PROSE(sources.carini.href));
        expect(reply.links).not.toContain(sources.carini.href);
        expect(reply.links).toContain(SITE);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(modes)(
    '%s: the German "Wann war das?" after the hosting question abstains',
    async (mode) => {
      const { window, ask } = chat(DE, mode, () => HTTP_OK, unknownFor(DE));
      try {
        await ask('Wie wird diese Website gehostet?');
        const reply = await ask('Wann war das?');
        expect(reply.text).not.toContain(fact(WEBSITE).answer.de);
        expect(reply.links).toEqual([]);
        expect(reply.text).toMatch(/nichts|nicht/);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

describe('New chat clears the retry state with the conversation', () => {
  afterEach(() => vi.unstubAllGlobals());
  const QUESTION = 'How is this website hosted?';
  const indexFetches = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).startsWith('/ask-content-'))
      .length;

  it('503 → New chat → restore → Retry offers nothing to replay', async () => {
    let status = HTTP_UNAVAILABLE;
    const { window, ask, panel, click } = chat(EN, 'index', () => status);
    try {
      const down = await ask(QUESTION);
      expect(down.retry).not.toBeNull();
      const fetches = indexFetches();
      click('[data-ask-reset]');
      click('[data-ask-restore]');
      status = HTTP_OK;
      expect(panel.querySelector('[data-ask-retry]')).toBeNull();
      expect(panel.querySelectorAll('[data-ask-reply]')).toHaveLength(0);
      expect(indexFetches()).toBe(fetches);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('a legitimate 503 still offers Retry, and Retry asks the question again', async () => {
    let status = HTTP_UNAVAILABLE;
    const { window, ask, panel } = chat(EN, 'index', () => status);
    try {
      const down = await ask(QUESTION);
      expect(down.retry).not.toBeNull();
      status = HTTP_OK;
      down.retry!.click();
      await vi.waitFor(() =>
        expect(panel.querySelectorAll('[data-ask-reply]')).toHaveLength(2),
      );
      await vi.waitFor(() =>
        expect(panel.querySelector('[data-ask-retry]')).toBeNull(),
      );
    } finally {
      await window.happyDOM.close();
    }
  });

  it('cancelling a request in flight leaves no retry behind', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const { window, panel, click } = chat(
      EN,
      'index',
      () => HTTP_UNAVAILABLE,
      () => undefined,
      hold,
    );
    try {
      panel.querySelector('textarea')!.value = QUESTION;
      panel
        .querySelector('form')!
        .dispatchEvent(new window.Event('submit') as unknown as Event);
      await vi.waitFor(() => expect(indexFetches()).toBeGreaterThan(0));
      click('[data-ask-reset]');
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(panel.querySelector('[data-ask-retry]')).toBeNull();
      expect(panel.querySelectorAll('[data-ask-reply]')).toHaveLength(0);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('the CV project inventory lists what the CV lists, in order', () => {
  const CV_PROJECT_ORDER = ['Hearthcoil', 'SpotifyTracker', 'MySpeed', 'Tutto'];

  it.each([EN, DE])('%s: all four projects, in the CV’s order', (locale) => {
    const text = fact('cv-projects').answer[locale];
    const positions = CV_PROJECT_ORDER.map((name) => text.indexOf(name));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('cites the page of each CV edition that lists the projects', () => {
    expect(sources['cv-projects'].href).toEqual({
      en: `${CV_DOWNLOADS.en}#page=2`,
      de: `${CV_DOWNLOADS.de}#page=2`,
    });
  });
});

describe('a follow-up edition after a CV request stays on the CV', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['Send me the CV', 'And in Swedish?', EN, /English and German only/],
    [
      'Schick mir den Lebenslauf',
      'Und auf Schwedisch?',
      DE,
      /nur auf Englisch und Deutsch/,
    ],
  ] as const)('%s → %s', async (first, followUp, page, note) => {
    const { window, ask, gateway } = chat(page, 'local');
    try {
      const opening = await ask(first);
      expect(opening.hrefs).toHaveLength(2);
      const reply = await ask(followUp);
      expect(reply.hrefs).toEqual([]);
      expect(reply.text).toMatch(note);
      expect(gateway).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});
