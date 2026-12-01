import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import { prepareQuestion } from '../../../services/ask/selection.ts';
import { facts, sourcePage } from './catalog';
import { cvRequest } from './cv-download';
import { setupAskWork } from './browser';
import { questionClauses } from './reviewed-questions';

const EN: Locale = 'en';
const DE: Locale = 'de';
const SPOKEN = 'portfolio-spoken-languages';
const ABACUS = 'abacus-workflow';
const WEBSITE = 'portfolio-website-architecture';
const fact = (id: string) => facts.find((entry) => entry.id === id)!;

type Mode = 'index' | 'local';

/** A built chat: what a visitor sees (links, text) and the gateway calls. */
function chat(lang: Locale, mode: Mode) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  const sent: string[] = [];
  const pages = [
    ...new Set(
      facts
        .map(({ sourceId }) => sourcePage(sourceId))
        .filter((href) => href.endsWith('/')),
    ),
  ].map((href) => ({ href, title: href, overview: [], sections: [] }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return Response.json({ locale: lang, pages });
      gateway.push(url);
      sent.push(String(init?.body ?? ''));
      return new Response(null, { status: 503 });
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
    offline: 'Offline.',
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
    };
  };
  return { window, ask, gateway, sent };
}

const files = (...codes: Locale[]) => codes.map((code) => CV_DOWNLOADS[code]);
const modes: Mode[] = ['index', 'local'];

// "Send me … but not …": inclusion, exclusion and "no file asked" are distinct;
// the files are (named, or all in page order) minus excluded, even when nothing
// was named.
const exclusions: readonly (readonly [string, Locale, Locale[]])[] = [
  ['Send me the CV, but not the German one', EN, [EN]],
  ['Send me your CV, but not the German one.', DE, [EN]],
  ['Send me the CV but not the English one', EN, [DE]],
  ['Schick mir deinen Lebenslauf, aber nicht auf Deutsch', DE, [EN]],
  ['Schick mir deinen Lebenslauf, aber nicht den deutschen', EN, [EN]],
  ['Schick mir deinen Lebenslauf, aber nicht den englischen', DE, [DE]],
  ['Send me the German CV but not the German one', EN, []],
  ['Schick mir den Lebenslauf, aber weder Deutsch noch Englisch', DE, []],
  ['Send me the CV, not English or German', EN, []],
];

// A file request is recognized on its own, whatever comes after it.
const acquisitions: readonly (readonly [string, Locale, Locale[]])[] = [
  ['Kann ich deinen Lebenslauf als PDF haben?', DE, [DE, EN]],
  ['Kann ich deinen Lebenslauf als PDF haben?', EN, [EN, DE]],
  ['Can I have your CV as a PDF?', EN, [EN, DE]],
  ['Could I get the German CV as a PDF?', EN, [DE]],
  ['Ich möchte den englischen Lebenslauf als PDF haben', DE, [EN]],
  ['Hand me the English résumé', EN, [EN]],
];

describe('cvRequest keeps inclusion, exclusion and no-file apart', () => {
  it.each(exclusions)('%s (%s)', (question, page, documents) => {
    expect(cvRequest(question, page)?.documents).toEqual(documents);
  });

  it.each(acquisitions)('%s (%s)', (question, page, documents) => {
    expect(cvRequest(question, page)?.documents).toEqual(documents);
  });

  it.each([
    'Do you have a CV?',
    'Can Timo speak English?',
    'Kann Timo Englisch sprechen?',
    'Which languages are listed on the CV?',
    'I would like to know what Timo does at Abacus',
  ])('no file is asked for: %s', (question) => {
    expect(cvRequest(question, EN)).toBeNull();
  });

  it('keeps the clauses in order with their type', () => {
    expect(
      cvRequest(
        'Send me the German CV and what does Timo do at Abacus and how is this website hosted?',
        EN,
      )?.clauses,
    ).toEqual([
      { type: 'document', languages: [DE], excluded: [], unsupported: false },
      { type: 'fact', text: 'what does Timo do at Abacus' },
      { type: 'fact', text: 'how is this website hosted?' },
    ]);
  });
});

describe('a file request is a local action in every mode', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(
    modes.flatMap((mode) =>
      [...exclusions, ...acquisitions].map(
        ([question, page, documents]) =>
          [mode, question, page, documents] as const,
      ),
    ),
  )('%s: %s (%s)', async (mode, question, page, documents) => {
    const { window, ask, gateway } = chat(page, mode);
    try {
      const reply = await ask(question);
      expect(reply.hrefs).toEqual(files(...documents));
      if (!documents.length)
        expect(reply.text).toMatch(
          page === DE ? /Keine passende Datei/ : /No matching file/,
        );
      expect(gateway).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});

// File first, then facts; every fact clause survives with its own boundary.
const mixedTurns: readonly (readonly [
  string,
  Locale,
  Locale[],
  string[],
  number,
])[] = [
  [
    'Send me your German CV and does Timo speak English?',
    EN,
    [DE],
    [SPOKEN],
    1,
  ],
  [
    'Schick mir den deutschen Lebenslauf und spricht Timo Englisch?',
    DE,
    [DE],
    [SPOKEN],
    1,
  ],
  ['Send me the German CV. Does Timo speak English?', EN, [DE], [SPOKEN], 1],
  [
    'Send me the German CV and what does Timo do at Abacus and how is this website hosted?',
    EN,
    [DE],
    [ABACUS, WEBSITE],
    2,
  ],
  [
    'Schick mir den deutschen Lebenslauf und was macht Timo bei Abacus und wie wird diese Website gehostet?',
    DE,
    [DE],
    [ABACUS, WEBSITE],
    2,
  ],
  [
    'Send me the CV, but not the German one, and does Timo speak English?',
    EN,
    [EN],
    [SPOKEN],
    1,
  ],
  [
    'Gib mir den deutschen Lebenslauf und sag mir, wie gut spricht Timo Englisch',
    DE,
    [DE],
    [SPOKEN],
    1,
  ],
  [
    'Send me the German CV and why does the hosting for this website include backups?',
    EN,
    [DE],
    [],
    1,
  ],
  [
    'Gib mir den deutschen Lebenslauf und sag mir, welche Sprachen darin stehen',
    DE,
    [DE],
    [SPOKEN],
    1,
  ],
  [
    'Give me the German CV and tell me which languages are in it',
    EN,
    [DE],
    [SPOKEN],
    1,
  ],
];

describe('a mixed turn keeps the file and every fact clause', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(mixedTurns)('index: %s', async (question, page, documents, ids) => {
    const { window, ask, gateway } = chat(page, 'index');
    try {
      const reply = await ask(question);
      expect(reply.hrefs).toEqual(files(...documents));
      for (const id of ids) expect(reply.text).toContain(fact(id).answer[page]);
      for (const other of [SPOKEN, ABACUS, WEBSITE].filter(
        (id) => !ids.includes(id),
      ))
        expect(reply.text).not.toContain(fact(other).answer[page]);
      expect(gateway).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  // Local mode: the file stays local; reviewed answers need no gateway, and an
  // open clause goes on as one question with its own boundary and no CV words.
  it.each(mixedTurns)(
    'local, gateway down: %s',
    async (question, page, documents, ids, factClauses) => {
      const { window, ask, gateway, sent } = chat(page, 'local');
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(...documents));
        if (ids.length) {
          for (const id of ids)
            expect(reply.text).toContain(fact(id).answer[page]);
          expect(gateway).toEqual([]);
          return;
        }
        expect(gateway).toEqual(['/api/ask']);
        const forwarded = (JSON.parse(sent[0]) as { question: string })
          .question;
        expect(questionClauses(forwarded)).toHaveLength(factClauses);
        expect(forwarded).not.toMatch(/cv|lebenslauf/i);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

// What the CV says is a fact question: it never downloads, and every route
// reaches the one spoken-languages fact, apart from programming languages.
const aboutCv: readonly (readonly [string, Locale])[] = [
  ["Which languages are listed on Timo's CV?", EN],
  ['Welche Sprachen stehen im Lebenslauf?', DE],
  ["Show me the English language level from Timo's CV", EN],
  ['Zeig mir Timos Englischniveau im deutschen Lebenslauf', DE],
  ['What languages does the CV list?', EN],
  ['Welche Sprachkenntnisse stehen in Timos Lebenslauf?', DE],
];

const notSpoken: readonly (readonly [string, Locale])[] = [
  ["Which programming languages are listed on Timo's CV?", EN],
  ['Welche Programmiersprachen stehen im Lebenslauf?', DE],
  ['In which languages is the CV available?', EN],
];

describe('questions about the CV contents', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(aboutCv)('shortcut answers %s', (question, locale) => {
    const { fallback } = prepareQuestion(question, locale);
    expect(fallback.status).toBe('answer');
    expect(fallback.claims.map(({ id }) => id)).toEqual([SPOKEN]);
  });

  it.each(notSpoken)(
    '%s is not the spoken-languages fact',
    (question, locale) => {
      const { fallback } = prepareQuestion(question, locale);
      expect(fallback.claims.map(({ id }) => id)).not.toContain(SPOKEN);
    },
  );

  it.each(
    aboutCv.flatMap((row) => modes.map((mode) => [mode, ...row] as const)),
  )(
    '%s: the fact and its citation, no download: %s',
    async (mode, question, locale) => {
      const { window, ask } = chat(locale, mode);
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual([]);
        expect(reply.text).toContain(fact(SPOKEN).answer[locale]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
