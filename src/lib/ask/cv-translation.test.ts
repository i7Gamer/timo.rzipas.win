import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '../../i18n';
import { CV_DOWNLOADS } from '../../data/cv';
import { setupAskWork } from './browser';
import { planQuestion } from './clause-plan';
import { cvRequest, editionFollowUp } from './cv-download';

const GATEWAY_DOWN = 503;
const MODES = ['index', 'local'] as const;
type Mode = (typeof MODES)[number];
const CV_HREFS = Object.values(CV_DOWNLOADS).sort();
const UNAVAILABLE_NOTE = {
  en: 'The CV exists in English and German only.',
  de: 'Den Lebenslauf gibt es nur auf Englisch und Deutsch.',
} as const;

/** A chat that records every gateway call; the gateway itself is down. */
async function chat(pageLocale: Locale, mode: Mode) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return Response.json({
          locale: url.includes('-de') ? 'de' : 'en',
          pages: [],
        });
      gateway.push(String(init?.body ?? ''));
      return new Response(null, { status: GATEWAY_DOWN });
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = pageLocale;
  window.document.body.innerHTML = `<section data-mode="${mode}" data-version="fixture"><div data-ask-result></div><form><p data-ask-topic hidden></p><textarea></textarea><button type="submit">Ask</button></form></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  panel.dataset.messages = JSON.stringify({
    wait: '…',
    partial: 'Partly.',
    offline: 'Offline.',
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
      expect(panel.querySelector('form button')!.hasAttribute('disabled')).toBe(
        false,
      );
    });
    return panel.querySelectorAll('[data-ask-reply]')[before]!;
  };
  return { window, ask, gateway };
}

/** The files a reply offers, in the order shown. */
const files = (reply: Element) =>
  [...reply.querySelectorAll('a[download]')].map((link) =>
    link.getAttribute('href'),
  );

const DE_FIRST = [CV_DOWNLOADS.de, CV_DOWNLOADS.en];

const SCRIPT = {
  en: {
    offer: 'Send me the CV',
    unsupported: 'Could you translate it into Japanese?',
    control: 'Could you send it in Japanese?',
    toGerman: 'Could you translate it into German?',
    direct: 'Translate your English CV into German',
    unrelated: 'Could you translate it into Japanese?',
  },
  de: {
    offer: 'Schick mir den Lebenslauf',
    unsupported: 'Kannst du ihn ins Japanische übersetzen?',
    control: 'Kannst du ihn auf Japanisch schicken?',
    toGerman: 'Kannst du ihn ins Deutsche übersetzen?',
    direct: 'Übersetze deinen englischen Lebenslauf ins Deutsche',
    unrelated: 'Kannst du es ins Japanische übersetzen?',
  },
} as const;

describe('a translation follow-up after the CV was offered', () => {
  afterEach(() => vi.unstubAllGlobals());

  describe.each(MODES)('in %s mode', (mode) => {
    it.each(['en', 'de'] as const)(
      'on a %s page an unsupported language keeps both files, says so, and calls no gateway',
      async (page) => {
        const { window, ask, gateway } = await chat(page, mode);
        try {
          const offer = await ask(SCRIPT[page].offer);
          expect(files(offer).sort()).toEqual(CV_HREFS);
          const calls = gateway.length;
          const reply = await ask(SCRIPT[page].unsupported);
          expect(files(reply).sort()).toEqual(CV_HREFS);
          expect(reply.textContent).toContain(UNAVAILABLE_NOTE[page]);
          expect(gateway).toHaveLength(calls);
        } finally {
          await window.happyDOM.close();
        }
      },
    );

    it.each(['en', 'de'] as const)(
      'on a %s page control: "send it in Japanese" behaves the same',
      async (page) => {
        const { window, ask, gateway } = await chat(page, mode);
        try {
          await ask(SCRIPT[page].offer);
          const calls = gateway.length;
          const reply = await ask(SCRIPT[page].control);
          expect(files(reply).sort()).toEqual(CV_HREFS);
          expect(reply.textContent).toContain(UNAVAILABLE_NOTE[page]);
          expect(gateway).toHaveLength(calls);
        } finally {
          await window.happyDOM.close();
        }
      },
    );

    it.each(['en', 'de'] as const)(
      'on a %s page a supported destination puts that edition first',
      async (page) => {
        const { window, ask } = await chat(page, mode);
        try {
          await ask(SCRIPT[page].offer);
          const reply = await ask(SCRIPT[page].toGerman);
          expect(files(reply)).toEqual(DE_FIRST);
          expect(reply.textContent).not.toContain(UNAVAILABLE_NOTE[page]);
        } finally {
          await window.happyDOM.close();
        }
      },
    );

    it.each(['en', 'de'] as const)(
      'on a %s page a direct source-to-destination request lists the destination first',
      async (page) => {
        const { window, ask } = await chat(page, mode);
        try {
          const reply = await ask(SCRIPT[page].direct);
          expect(files(reply)).toEqual(DE_FIRST);
        } finally {
          await window.happyDOM.close();
        }
      },
    );

    it.each(['en', 'de'] as const)(
      'on a %s page "translate it" without a CV offer before it is left alone',
      async (page) => {
        const { window, ask } = await chat(page, mode);
        try {
          const reply = await ask(SCRIPT[page].unrelated);
          expect(files(reply)).toEqual([]);
          expect(reply.textContent).not.toContain(UNAVAILABLE_NOTE[page]);
        } finally {
          await window.happyDOM.close();
        }
      },
    );
  });
});

describe('editionFollowUp with a translation request', () => {
  it.each([
    ['Could you translate it into Japanese?', 'en', ['en', 'de'], true],
    ['Could you translate it into German?', 'en', ['de', 'en'], false],
    ['Please translate it to English', 'de', ['en', 'de'], false],
    ['Kannst du ihn ins Japanische übersetzen?', 'de', ['de', 'en'], true],
    ['Kannst du ihn ins Deutsche übersetzen?', 'en', ['de', 'en'], false],
  ] as const)('%j', (question, page, documents, unavailable) => {
    const request = editionFollowUp(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.unavailable === true).toBe(unavailable);
  });

  it.each([
    'Could you translate it?',
    'Translate it into Klingonese please, and tell me about MySpeed',
    'Kannst du es übersetzen?',
  ])('%j names no language, so it is not an edition follow-up', (question) => {
    expect(editionFollowUp(question, 'en')).toBeNull();
  });
});

describe('cvRequest orders a translation by its destination', () => {
  it.each([
    ['Translate your English CV into German', 'en', ['de', 'en']],
    ['Translate your German CV into English', 'de', ['en', 'de']],
    ['Übersetze deinen englischen Lebenslauf ins Deutsche', 'en', ['de', 'en']],
    ['Send me the English CV translated into German', 'en', ['de', 'en']],
    ['Send me the German and the English CV', 'en', ['de', 'en']],
    ['Send me the CV in English', 'de', ['en', 'de']],
  ] as const)('%j', (question, page, documents) => {
    expect(cvRequest(question, page)?.documents).toEqual(documents);
  });
});

const DIRECTION = {
  en: {
    destinationLast: 'Can you translate it from English into German?',
    destinationFirst: 'Can you translate it into German from English?',
    reversed: 'Can you translate it from German into English?',
    direct: 'Translate the CV from English to the German version',
    unsupportedDestination: 'Can you translate it from English into Japanese?',
    unsupportedSource: 'Can you translate it from Japanese into German?',
    sourceOnly: 'Can you translate it from English?',
  },
  de: {
    destinationLast: 'Kannst du ihn von Englisch ins Deutsche übersetzen?',
    destinationFirst: 'Kannst du ihn ins Deutsche vom Englischen übersetzen?',
    reversed: 'Kannst du ihn aus dem Deutschen ins Englische übersetzen?',
    direct: 'Übersetze deinen Lebenslauf vom Englischen auf Deutsch',
    unsupportedDestination:
      'Kannst du ihn von Englisch ins Japanische übersetzen?',
    unsupportedSource:
      'Kannst du ihn aus dem Japanischen ins Deutsche übersetzen?',
    sourceOnly: 'Kannst du ihn aus dem Englischen übersetzen?',
  },
} as const;

describe('a translation names its source and its destination', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['en', 'de'] as const)(
    'on a %s page the shared planner leads with the destination and keeps both files',
    (page) => {
      const d = DIRECTION[page];
      const plan = (question: string, offered = true) =>
        planQuestion(question, page, offered);
      for (const question of [
        d.destinationLast,
        d.destinationFirst,
        d.direct,
      ]) {
        expect(plan(question)).toMatchObject({
          action: 'document',
          documents: ['de', 'en'],
        });
        expect(plan(question).unavailable).toBeUndefined();
      }
      expect(plan(d.reversed)).toMatchObject({ documents: ['en', 'de'] });
      expect(plan(d.unsupportedDestination)).toMatchObject({
        action: 'document',
        unavailable: true,
      });
      expect(plan(d.unsupportedSource)).toMatchObject({
        documents: ['de', 'en'],
        unavailable: true,
      });
      expect(plan(d.sourceOnly)).toMatchObject({
        action: 'document',
        documents: page === 'en' ? ['en', 'de'] : ['de', 'en'],
      });
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page the same request without a CV offer is left alone',
    (page) => {
      const d = DIRECTION[page];
      for (const question of [
        d.destinationLast,
        d.destinationFirst,
        d.reversed,
        d.unsupportedDestination,
      ])
        expect(planQuestion(question, page, false)).toMatchObject({
          action: 'fact',
        });
    },
  );

  describe.each(MODES)('in %s mode', (mode) => {
    it.each(['en', 'de'] as const)(
      'on a %s page the follow-up shows the destination edition first and calls no gateway',
      async (page) => {
        const d = DIRECTION[page];
        const { window, ask, gateway } = await chat(page, mode);
        try {
          await ask(SCRIPT[page].offer);
          const calls = gateway.length;
          for (const [question, order] of [
            [d.destinationLast, DE_FIRST],
            [d.destinationFirst, DE_FIRST],
            [d.reversed, [CV_DOWNLOADS.en, CV_DOWNLOADS.de]],
          ] as const) {
            const reply = await ask(question);
            expect(files(reply)).toEqual(order);
            expect(reply.textContent).not.toContain(UNAVAILABLE_NOTE[page]);
          }
          const unsupported = await ask(d.unsupportedDestination);
          expect(files(unsupported).sort()).toEqual(CV_HREFS);
          expect(unsupported.textContent).toContain(UNAVAILABLE_NOTE[page]);
          expect(gateway).toHaveLength(calls);
        } finally {
          await window.happyDOM.close();
        }
      },
    );

    it.each(['en', 'de'] as const)(
      'on a %s page a direct source-and-destination request lists the destination first',
      async (page) => {
        const { window, ask, gateway } = await chat(page, mode);
        try {
          const reply = await ask(DIRECTION[page].direct);
          expect(files(reply)).toEqual(DE_FIRST);
          expect(gateway).toHaveLength(0);
        } finally {
          await window.happyDOM.close();
        }
      },
    );
  });
});

const POLITE = {
  en: {
    polite: 'Can you translate it from English to German for me, please?',
    joined: 'Please translate it into German or French',
    joinedFirst: 'Please translate it into French or German',
    politeJoined: 'Could you translate it for me into Japanese or Korean?',
    noLanguage: 'Could you translate it for me, please?',
    notTheFile: 'Please translate this sentence into German for me',
  },
  de: {
    polite:
      'Kannst du ihn bitte für mich vom Englischen ins Deutsche übersetzen?',
    joined: 'Übersetze ihn bitte ins Deutsche oder Französische',
    joinedFirst: 'Übersetze ihn bitte ins Französische oder Deutsche',
    politeJoined:
      'Kannst du ihn für mich ins Japanische oder Koreanische übersetzen?',
    noLanguage: 'Kannst du ihn bitte für mich übersetzen?',
    notTheFile: 'Übersetze diesen Satz bitte für mich ins Deutsche',
  },
} as const;

describe('polite additions and joined destinations after a CV offer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['en', 'de'] as const)(
    'on a %s page the shared planner keeps both files, destination first',
    (page) => {
      const p = POLITE[page];
      const plan = (question: string) => planQuestion(question, page, true);
      for (const question of [p.polite, p.joined, p.joinedFirst]) {
        expect(plan(question)).toMatchObject({
          action: 'document',
          documents: ['de', 'en'],
        });
      }
      expect(plan(p.polite).unavailable).toBeUndefined();
      expect(plan(p.joined).unavailable).toBe(true);
      expect(plan(p.joinedFirst).unavailable).toBe(true);
      expect(plan(p.politeJoined)).toMatchObject({
        action: 'document',
        unavailable: true,
      });
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page requests that are not about the CV stay facts',
    (page) => {
      const p = POLITE[page];
      for (const question of [p.noLanguage, p.notTheFile])
        expect(planQuestion(question, page, true)).toMatchObject({
          action: 'fact',
        });
      for (const question of [p.polite, p.joined, p.politeJoined])
        expect(planQuestion(question, page, false)).toMatchObject({
          action: 'fact',
        });
    },
  );

  describe.each(MODES)('in %s mode', (mode) => {
    it.each(['en', 'de'] as const)(
      'on a %s page the follow-ups keep both files and call no gateway',
      async (page) => {
        const p = POLITE[page];
        const { window, ask, gateway } = await chat(page, mode);
        try {
          await ask(SCRIPT[page].offer);
          const calls = gateway.length;
          const polite = await ask(p.polite);
          expect(files(polite)).toEqual(DE_FIRST);
          expect(polite.textContent).not.toContain(UNAVAILABLE_NOTE[page]);
          for (const question of [p.joined, p.joinedFirst]) {
            const reply = await ask(question);
            expect(files(reply)).toEqual(DE_FIRST);
            expect(reply.textContent).toContain(UNAVAILABLE_NOTE[page]);
          }
          const unsupported = await ask(p.politeJoined);
          expect(files(unsupported).sort()).toEqual(CV_HREFS);
          expect(unsupported.textContent).toContain(UNAVAILABLE_NOTE[page]);
          expect(gateway).toHaveLength(calls);
        } finally {
          await window.happyDOM.close();
        }
      },
    );

    it.each(['en', 'de'] as const)(
      'on a %s page the same requests without an offer are left alone',
      async (page) => {
        const p = POLITE[page];
        const { window, ask } = await chat(page, mode);
        try {
          for (const question of [p.polite, p.joined]) {
            const reply = await ask(question);
            expect(files(reply)).toEqual([]);
          }
        } finally {
          await window.happyDOM.close();
        }
      },
    );
  });
});
