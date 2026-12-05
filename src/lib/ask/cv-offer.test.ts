// The additive CV offer: any turn that mentions the CV offers BOTH published
// PDFs as links, the named edition (else the page's) first; a fact part of the
// turn is still answered; a file-only turn makes no model call. Nothing is
// downloaded by itself and no wording excludes a file.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CV_DOWNLOADS } from '../../data/cv';
import type { Locale } from '../../i18n';
import { prepareQuestion } from '../../../services/ask/selection.ts';
import { facts, sourcePage } from './catalog';
import { planQuestion } from './clause-plan';
import { cvRequest } from './cv-download';
import { setupAskWork } from './browser';
import { questionClauses } from './reviewed-questions';

const EN: Locale = 'en';
const DE: Locale = 'de';
const SPOKEN = 'portfolio-spoken-languages';
const fact = (id: string) => facts.find((entry) => entry.id === id)!;
const files = (...codes: Locale[]) => codes.map((code) => CV_DOWNLOADS[code]);

// [question, page locale, offered files in order]
const FILE_ONLY: readonly (readonly [string, Locale, Locale[]])[] = [
  ['cv', EN, [EN, DE]],
  ['Lebenslauf bitte', DE, [DE, EN]],
  ['Send me the CV', DE, [DE, EN]],
  ['Can I have your résumé as a PDF?', EN, [EN, DE]],
  ['Download the German CV', EN, [DE, EN]],
  ['Schick mir den englischen Lebenslauf', DE, [EN, DE]],
  ['Download both CVs', DE, [DE, EN]],
  ['Send me the CV in English and German', DE, [EN, DE]],
  ['Send me the CV, in German', EN, [DE, EN]],
  // A fragment made only of edition filler words is part of the file request.
  ['Send me the CV. The German one, please.', EN, [DE, EN]],
  ['Schick mir den Lebenslauf. Die deutsche Version bitte.', EN, [DE, EN]],
  // Old exclusion wording is no longer special: both files are still offered.
  ['Send me the CV, but not the German one', EN, [DE, EN]],
  ['Do you have an English CV?', DE, [EN, DE]],
];

const UNAVAILABLE: readonly (readonly [string, Locale, Locale[]])[] = [
  ['Send me the CV in French', EN, [EN, DE]],
  ['Schick mir den schwedischen Lebenslauf', DE, [DE, EN]],
  ['Send me the Swiss German CV', EN, [EN, DE]],
  // Any language or nationality adjective that is not English or German.
  ['Send me the CV in Danish', EN, [EN, DE]],
  ['Do you have a Danish CV?', DE, [DE, EN]],
  ['Schick mir den Lebenslauf auf Dänisch', DE, [DE, EN]],
  ['Gibt es den Lebenslauf auf Norwegisch?', EN, [EN, DE]],
  ['Download the Finnish resume', DE, [DE, EN]],
  ['Send me the Czech version of your CV', EN, [EN, DE]],
  ['Ich brauche den ungarischen Lebenslauf', DE, [DE, EN]],
  ['Send me the Greek CV, please', DE, [DE, EN]],
  ['Is there a Ukrainian CV?', EN, [EN, DE]],
  // Chinese varieties.
  ['Send me the CV in Mandarin', EN, [EN, DE]],
  ['Send me the Mandarin Chinese CV', DE, [DE, EN]],
  ['Do you have a Cantonese resume?', EN, [EN, DE]],
  ['Schick mir den Lebenslauf auf Chinesisch', DE, [DE, EN]],
  ['Gibt es den Lebenslauf auf Mandarin?', EN, [EN, DE]],
  ['Ich brauche den kantonesischen Lebenslauf', DE, [DE, EN]],
];

// Questions about which files exist are a file request, not a CV fact.
const AVAILABILITY: readonly (readonly [string, Locale, Locale[]])[] = [
  ['Which languages can I download your CV in?', EN, [EN, DE]],
  ['What languages is the CV available in?', DE, [DE, EN]],
  ['In which languages do you offer the resume?', EN, [EN, DE]],
  ['Which editions of the CV exist?', EN, [EN, DE]],
  ['In welchen Sprachen kann ich den Lebenslauf herunterladen?', DE, [DE, EN]],
  ['In welchen Sprachen gibt es den Lebenslauf?', EN, [EN, DE]],
  ['Welche Sprachen sind für den Lebenslauf verfügbar?', DE, [DE, EN]],
  // Predicates about the file's own language.
  ['What languages does your CV come in?', EN, [EN, DE]],
  ['What language is your résumé written in?', DE, [DE, EN]],
  ['In which languages can I get your resume?', EN, [EN, DE]],
  ['Is your CV available in other languages?', DE, [DE, EN]],
  ['In welcher Sprache ist dein Lebenslauf geschrieben?', DE, [DE, EN]],
  ['In welchen Sprachen gibt es die Datei des Lebenslaufs?', EN, [EN, DE]],
  ['In welchen Sprachen ist der Lebenslauf verfügbar?', EN, [EN, DE]],
  // German genitives of Lebenslauf.
  [
    'In welcher Sprache ist die Datei des Lebenslaufes geschrieben?',
    DE,
    [DE, EN],
  ],
];

const GERMAN_GENITIVES: readonly (readonly [string, Locale, Locale[]])[] = [
  ['Den Download des Lebenslaufs bitte', DE, [DE, EN]],
  ['Die Datei des Lebenslaufes bitte', EN, [EN, DE]],
  ['Gibt es den Download des Lebenslaufs auf Englisch?', DE, [EN, DE]],
];

// A reply-language preference: nothing to download, nothing to ask a model.
const LANGUAGE_SWITCHES: readonly (readonly [string, Locale, Locale])[] = [
  ['Answer in German', EN, DE],
  ['Antworte auf Englisch', DE, EN],
  ['Antworte bitte auf Englisch', DE, EN],
  ['Please reply in English', DE, EN],
  ['Can you answer in German?', EN, DE],
  ['Kannst du auf Englisch antworten?', DE, EN],
  ['Switch to German', EN, DE],
  ['Wechsle auf Deutsch', EN, DE],
  ['Speak German', EN, DE],
  ['Respond in English from now on', DE, EN],
  ['Ab jetzt auf Deutsch bitte', EN, DE],
  ['auf Englisch bitte', DE, EN],
  ['In German, please', EN, DE],
];

// [question, page locale, offered files in order, unavailable edition named]
const EDITION_FOLLOW_UPS: readonly (readonly [
  string,
  Locale,
  Locale[],
  boolean,
])[] = [
  ['The German one, please', EN, [DE, EN], false],
  ['The English one', DE, [EN, DE], false],
  ['German please', EN, [DE, EN], false],
  ['In German, please.', EN, [DE, EN], false],
  ['Die deutsche bitte', DE, [DE, EN], false],
  ['Die englische Version, bitte', DE, [EN, DE], false],
  ['Auf Englisch bitte', DE, [EN, DE], false],
  ['In Danish, please', EN, [EN, DE], true],
  ['In Mandarin, please', DE, [DE, EN], true],
  ['The Swiss German one please', EN, [EN, DE], true],
  ['Die französische bitte', DE, [DE, EN], true],
  ['Auf Chinesisch bitte', EN, [EN, DE], true],
  // Polite and pronominal wording.
  ['Can I get it in German?', EN, [DE, EN], false],
  ['Could I have the English one, please?', DE, [EN, DE], false],
  ['Do you have it in German too?', EN, [DE, EN], false],
  ['Kann ich ihn auf Englisch haben?', DE, [EN, DE], false],
  ['Kann ich ihn auch auf Deutsch bekommen?', EN, [DE, EN], false],
  ['Hast du ihn auch auf Englisch?', DE, [EN, DE], false],
  ['Could I have it in Danish, please?', EN, [EN, DE], true],
  ['Kann ich ihn auf Chinesisch bekommen?', DE, [DE, EN], true],
];

// Not an edition request even right after an offer.
const NOT_EDITION_FOLLOW_UPS = [
  'Answer in German',
  'Antworte bitte auf Englisch',
  'Does Timo speak German?',
  'The German one, please, and what does Timo do?',
  'Which one is newer?',
  'Can I ask in German?',
  'Can you answer in German?',
  'Kann Timo Deutsch?',
  'Do you speak German?',
  'Kann ich auf Englisch fragen?',
  'Please',
];

// The CV is only the place the content is: no file-edition caveat.
const CONTENT_ABOUT_LANGUAGE: readonly (readonly [string, Locale, RegExp])[] = [
  ['Does the CV say he speaks French?', EN, /french/i],
  ['Steht im Lebenslauf, dass er Französisch spricht?', DE, /franz/i],
  ['Does the CV mention Danish?', EN, /danish/i],
  ['Steht im Lebenslauf etwas zu Dänisch?', DE, /d.nisch/i],
  ['Which languages does Timo speak according to his CV?', EN, /speak/i],
  ['Welche Sprachen spricht Timo laut Lebenslauf?', DE, /spricht/i],
  ['Welche Sprachen stehen im Lebenslaufs?', DE, /stehen/i],
];

// [question, page locale, offered files, fact text pattern]
const MIXED: readonly (readonly [string, Locale, Locale[], RegExp])[] = [
  ['Give me a summary of his CV', EN, [EN, DE], /summary of his cv/i],
  ['Which projects are on your CV?', DE, [DE, EN], /projects are on your cv/i],
  [
    'Send the German CV and tell me what you do at Abacus',
    EN,
    [DE, EN],
    /abacus/i,
  ],
  [
    'Schick mir den Lebenslauf und spricht Timo Englisch?',
    DE,
    [DE, EN],
    /spricht timo englisch/i,
  ],
];

const REPLY_ONLY = [
  'Answer in German',
  'Antworte bitte auf Englisch',
  'auf Englisch bitte',
  'Does Timo speak German?',
];

describe('cvRequest offers both files for every CV mention', () => {
  it.each(FILE_ONLY)('file only: %s (%s)', (question, page, documents) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toBeUndefined();
    expect(request?.unavailable).toBeUndefined();
  });

  it.each(UNAVAILABLE)(
    'an edition that does not exist: %s (%s)',
    (question, page, documents) => {
      const request = cvRequest(question, page);
      expect(request?.documents).toEqual(documents);
      expect(request?.unavailable).toBe(true);
      expect(request?.fact).toBeUndefined();
    },
  );

  it.each(CONTENT_ABOUT_LANGUAGE)(
    'a content question about a language: %s (%s)',
    (question, page, pattern) => {
      const request = cvRequest(question, page);
      expect(request?.unavailable).toBeUndefined();
      expect(request?.fact).toMatch(pattern);
      expect(request?.documents).toHaveLength(2);
    },
  );

  it.each(AVAILABILITY)(
    'which files exist is a file request: %s (%s)',
    (question, page, documents) => {
      const request = cvRequest(question, page);
      expect(request?.documents).toEqual(documents);
      expect(request?.fact).toBeUndefined();
      expect(request?.unavailable).toBeUndefined();
    },
  );

  it.each(GERMAN_GENITIVES)(
    'German genitives of Lebenslauf: %s (%s)',
    (question, page, documents) => {
      const request = cvRequest(question, page);
      expect(request?.documents).toEqual(documents);
      expect(request?.fact).toBeUndefined();
    },
  );

  it.each(CONTENT_ABOUT_LANGUAGE)(
    'a fact about languages in the CV stays a fact: %s (%s)',
    (question, page) => {
      const request = cvRequest(question, page);
      expect(request?.fact).toBeDefined();
    },
  );

  it.each(MIXED)('mixed: %s (%s)', (question, page, documents, pattern) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(request?.fact).toMatch(pattern);
  });

  it.each(REPLY_ONLY)('no CV mention, no file: %s', (question) => {
    expect(cvRequest(question, EN)).toBeNull();
    expect(planQuestion(question, EN).documents).toBeUndefined();
  });
});

describe('an edition follow-up after an offer of the files', () => {
  it.each(EDITION_FOLLOW_UPS)(
    'is a file request: %s (%s)',
    (question, page, documents, unavailable) => {
      const plan = planQuestion(question, page, true);
      expect(plan).toMatchObject({ action: 'document', documents });
      expect(plan.unavailable).toBe(unavailable ? true : undefined);
      expect(plan.factQuestion).toBeUndefined();
    },
  );

  it.each(EDITION_FOLLOW_UPS)(
    'is no CV request without an offer: %s (%s)',
    (question, page) => {
      expect(planQuestion(question, page).documents).toBeUndefined();
      expect(planQuestion(question, page, false).documents).toBeUndefined();
    },
  );

  it.each(NOT_EDITION_FOLLOW_UPS)(
    'is not an edition request: %s',
    (question) => {
      expect(planQuestion(question, EN, true).documents).toBeUndefined();
    },
  );

  it('a turn that names the CV itself does not need the offer', () => {
    expect(planQuestion('Send me the CV', EN, true).documents).toEqual([
      EN,
      DE,
    ]);
  });
});

describe('a reply-language switch', () => {
  it.each(LANGUAGE_SWITCHES)(
    'is local, offers no file: %s (%s)',
    (question, page, target) => {
      const plan = planQuestion(question, page);
      expect(plan).toMatchObject({ action: 'language', replyLocale: target });
      expect(plan.documents).toBeUndefined();
      expect(plan.factQuestion).toBeUndefined();
    },
  );

  it.each(['Answer in German', 'Can you answer in German?'])(
    'wins over the edition follow-up after an offer: %s',
    (question) => {
      const plan = planQuestion(question, EN, true);
      expect(plan.action).toBe('language');
      expect(plan.documents).toBeUndefined();
    },
  );

  it.each([
    'Does Timo speak German?',
    'What does the CV say about German?',
    'Answer in French',
    'Answer the question in detail',
    'Why did Timo switch to German?',
  ])('is not a switch: %s', (question) => {
    expect(planQuestion(question, EN).action).not.toBe('language');
  });

  it('a CV request in the same turn is still a document request', () => {
    const plan = planQuestion('Answer in German and send me the CV', EN);
    expect(plan.action).toBe('document');
    expect(plan.documents).toEqual([EN, DE]);
    expect(plan.factQuestion).toBeUndefined();
  });
});

describe('planQuestion', () => {
  it('a file-only turn is a document action', () => {
    const plan = planQuestion('Lebenslauf bitte', DE);
    expect(plan).toMatchObject({ action: 'document', documents: [DE, EN] });
    expect(plan.factQuestion).toBeUndefined();
  });

  it('a mixed turn is answered as a fact and carries the files', () => {
    const plan = planQuestion('Give me a summary of his CV', EN);
    expect(plan).toMatchObject({ action: 'fact', documents: [EN, DE] });
    expect(plan.factQuestion).toMatch(/summary/);
  });

  it('keeps the reply language apart from the file order', () => {
    const plan = planQuestion('Do you have an English CV?', DE);
    expect(plan.replyLocale).toBe(EN);
    expect(plan.documents).toEqual([EN, DE]);
  });
});

type Mode = 'index' | 'local';

/** A built chat: what a visitor sees (links, text) and the gateway calls. */
function chat(lang: Locale, mode: Mode) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  const sent: string[] = [];
  const contentLoads: string[] = [];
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
      if (url.startsWith('/ask-content-')) {
        contentLoads.push(url);
        return Response.json({
          locale: url.includes('-de.') ? 'de' : 'en',
          pages,
        });
      }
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
  return { window, ask, gateway, sent, contentLoads };
}

describe('the chat renders the offer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['index', 'local'] as const)(
    '%s: a file-only turn shows both links in order and calls no model',
    async (mode) => {
      const { window, ask, gateway } = chat(EN, mode);
      try {
        const reply = await ask('Download the German CV');
        expect(reply.hrefs).toEqual(files(DE, EN));
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('an unavailable edition gets both links and one short line', async () => {
    const { window, ask, gateway } = chat(DE, 'local');
    try {
      const reply = await ask('Schick mir den schwedischen Lebenslauf');
      expect(reply.hrefs).toEqual(files(DE, EN));
      expect(reply.text).toMatch(/nur auf Englisch und Deutsch/);
      expect(gateway).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it.each([
    ["Which languages are listed on Timo's CV?", EN, [EN, DE]],
    ['Welche Sprachen stehen im Lebenslauf?', DE, [DE, EN]],
    [
      'Give me the German CV and tell me which languages are in it',
      EN,
      [DE, EN],
    ],
  ] as const)(
    'a fact on the CV is answered and both links follow: %s',
    async (question, page, documents) => {
      const { window, ask, gateway } = chat(page, 'index');
      try {
        const reply = await ask(question);
        expect(reply.text).toContain(fact(SPOKEN).answer[page]);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('an open fact clause goes on to the gateway without the file words', async () => {
    const { window, ask, gateway, sent } = chat(EN, 'local');
    try {
      const reply = await ask(
        'Send me the German CV and why does the hosting for this website include backups?',
      );
      expect(reply.hrefs).toEqual(files(DE, EN));
      expect(gateway).toEqual(['/api/ask']);
      const forwarded = (JSON.parse(sent[0]) as { question: string }).question;
      expect(questionClauses(forwarded)).toHaveLength(1);
      expect(forwarded).not.toMatch(/cv|german/i);
    } finally {
      await window.happyDOM.close();
    }
  });

  it.each([
    ['index', 'Which languages can I download your CV in?', EN],
    ['local', 'In welchen Sprachen kann ich den Lebenslauf herunterladen?', DE],
  ] as const)(
    '%s: during an outage, "%s" shows both links, no gateway call, no Offline',
    async (mode, question, page) => {
      const { window, ask, gateway } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(page, page === EN ? DE : EN));
        expect(reply.text).not.toContain('Offline.');
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['index', 'Send me the CV', 'The German one, please', EN, [DE, EN], false],
    ['local', 'Send me the CV', 'The German one, please', EN, [DE, EN], false],
    ['local', 'Send me the CV', 'In Danish, please', EN, [EN, DE], true],
    ['index', 'Lebenslauf bitte', 'Auf Mandarin bitte', DE, [DE, EN], true],
    ['local', 'Lebenslauf bitte', 'Die englische bitte', DE, [EN, DE], false],
  ] as const)(
    '%s: after the offer, "%s" then "%s" needs no gateway',
    async (mode, first, followUp, page, documents, caveat) => {
      const { window, ask, gateway } = chat(page, mode);
      try {
        await ask(first);
        const reply = await ask(followUp);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text).not.toContain('Offline.');
        expect(reply.text).toMatch(
          caveat
            ? /English and German only|nur auf Englisch und Deutsch/
            : /^(?!.*(German only|nur auf))/s,
        );
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('"The German one" with no offer before it is not a CV request', async () => {
    const { window, ask } = chat(EN, 'local');
    try {
      expect((await ask('The German one, please')).hrefs).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('only the turn right before counts as the offer', async () => {
    const { window, ask } = chat(EN, 'index');
    try {
      await ask('Send me the CV');
      await ask('Does Timo speak German?');
      expect((await ask('The German one, please')).hrefs).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it.each([
    ['index', 'Answer in German', EN, /auf Deutsch/],
    ['local', 'Antworte auf Englisch', DE, /in English/],
  ] as const)(
    '%s: "%s" during an outage is acknowledged locally, with no links',
    async (mode, question, page, acknowledgement) => {
      const { window, ask, gateway } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual([]);
        expect(reply.text).toMatch(acknowledgement);
        expect(reply.text).not.toContain('Offline.');
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['Answer in German', EN, "Which languages are listed on Timo's CV?", DE],
    ['Antworte auf Englisch', DE, 'Welche Sprachen stehen im Lebenslauf?', EN],
  ] as const)(
    'after "%s" the next normal question is answered in that language',
    async (switchLine, page, next, target) => {
      const { window, ask, gateway } = chat(page, 'index');
      try {
        await ask(switchLine);
        const reply = await ask(next);
        expect(reply.text).toContain(fact(SPOKEN).answer[target]);
        expect(reply.hrefs).toEqual(files(target, target === EN ? DE : EN));
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['index', 'What languages does your CV come in?', EN, [EN, DE]],
    ['local', 'What language is your résumé written in?', EN, [EN, DE]],
    [
      'local',
      'In welcher Sprache ist dein Lebenslauf geschrieben?',
      DE,
      [DE, EN],
    ],
    ['index', 'Den Download des Lebenslaufs bitte', DE, [DE, EN]],
  ] as const)(
    '%s: "%s" during an outage shows both links and no Offline',
    async (mode, question, page, documents) => {
      const { window, ask, gateway } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text).not.toContain('Offline.');
        expect(reply.text).not.toContain(fact(SPOKEN).answer[page]);
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['Send me the CV', 'Can I get it in German?', EN, [DE, EN]],
    ['Lebenslauf bitte', 'Kann ich ihn auf Englisch haben?', DE, [EN, DE]],
  ] as const)(
    'after the offer "%s", "%s" picks the edition without the gateway',
    async (first, followUp, page, documents) => {
      const { window, ask, gateway } = chat(page, 'local');
      try {
        await ask(first);
        const reply = await ask(followUp);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text).not.toContain('Offline.');
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('"Can I get it in German?" with no offer before it is no CV request', async () => {
    const { window, ask } = chat(EN, 'local');
    try {
      expect((await ask('Can I get it in German?')).hrefs).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('a reply-only language switch offers no file', async () => {
    const { window, ask } = chat(EN, 'index');
    try {
      expect((await ask('answer in German')).hrefs).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('what the CV says still reaches the spoken-languages fact', () => {
  it.each([
    ["Which languages are listed on Timo's CV?", EN],
    ['Welche Sprachkenntnisse stehen in Timos Lebenslauf?', DE],
  ] as const)('%s', (question, locale) => {
    const { fallback } = prepareQuestion(question, locale);
    expect(fallback.claims.map(({ id }) => id)).toEqual([SPOKEN]);
  });

  it('programming languages are not the spoken-languages fact', () => {
    const { fallback } = prepareQuestion(
      "Which programming languages are listed on Timo's CV?",
      EN,
    );
    expect(fallback.claims.map(({ id }) => id)).not.toContain(SPOKEN);
  });
});

// Round 15: send/copy/give wording after an offer, any language word after
// "in"/"auf", and "what language is the CV in" (the file, not the skills).
const ONLY_EN_DE = {
  [EN]: 'The CV exists in English and German only.',
  [DE]: 'Den Lebenslauf gibt es nur auf Englisch und Deutsch.',
};
const PUBLISHED_IN = {
  [EN]: 'The CV is published in English and German.',
  [DE]: 'Den Lebenslauf gibt es auf Englisch und Deutsch.',
};
const LEAD = { [EN]: 'Here is the CV:', [DE]: 'Hier ist der Lebenslauf:' };
const SPOKEN_ASKS = [
  ['Which languages does Timo speak?', EN],
  ['Welche Sprachen spricht Timo?', DE],
] as const;

describe('round 15: unavailable language words are found by position', () => {
  it.each([
    'Send me the CV in Nepali',
    'Send me the CV in Esperanto, please',
    'Could you send me your résumé in Zulu?',
    'Do you have the CV in Amharic language?',
  ])('%s offers both files with the notice', (question) => {
    expect(cvRequest(question, EN)).toMatchObject({
      documents: [EN, DE],
      unavailable: true,
    });
  });

  it.each([
    'Schick mir den Lebenslauf auf Nepalesisch',
    'Ich brauche den Lebenslauf auf Amharisch',
    'Gibt es den Lebenslauf in Esperanto?',
  ])('%s offers both files with the notice', (question) => {
    expect(cvRequest(question, DE)).toMatchObject({
      documents: [DE, EN],
      unavailable: true,
    });
  });

  it.each([
    'Send me the CV in PDF',
    'Send me the CV in a PDF',
    'Send me the CV in one file',
    'Send me the CV in English',
    'Send me the CV in both languages',
    'Schick mir den Lebenslauf als PDF',
    'Schick mir den Lebenslauf in einer Datei',
    'Schick mir den Lebenslauf auf Deutsch',
  ])('%s is no unavailable language', (question) => {
    expect(cvRequest(question, EN)?.unavailable).toBeUndefined();
  });

  it('a Swiss German request keeps naming no edition', () => {
    expect(cvRequest('Send me the CV in Swiss German', DE)).toEqual({
      documents: [DE, EN],
      unavailable: true,
    });
  });
});

describe('round 15: an edition follow-up uses the usual request verbs', () => {
  it.each([
    ['Could you send it in German?', EN, [DE, EN], false],
    ['Could you give me a copy in German?', EN, [DE, EN], false],
    ['Could you send me a copy in Nepali?', EN, [EN, DE], true],
    ['In Nepali, please', EN, [EN, DE], true],
    ['In Esperanto please', DE, [DE, EN], true],
    ['Kannst du ihn mir bitte auf Deutsch schicken?', DE, [DE, EN], false],
    ['Kannst du mir eine Kopie auf Englisch geben?', DE, [EN, DE], false],
    ['Kannst du ihn mir auf Nepalesisch schicken?', DE, [DE, EN], true],
    ['Auf Nepalesisch bitte', DE, [DE, EN], true],
  ] as const)('%s', (question, page, documents, unavailable) => {
    const plan = planQuestion(question, page, true);
    expect(plan.action).toBe('document');
    expect(plan.documents).toEqual(documents);
    expect(Boolean(plan.unavailable)).toBe(unavailable);
  });

  it.each([
    ['Could you send it in German?', EN],
    ['In Nepali, please', EN],
    ['Kannst du ihn mir bitte auf Deutsch schicken?', DE],
  ] as const)('without an offer, "%s" is no CV request', (question, page) => {
    expect(planQuestion(question, page, false).documents).toBeUndefined();
    expect(planQuestion(question, page).documents).toBeUndefined();
  });

  it.each([
    ['Answer in German', EN],
    ['Antworte bitte auf Deutsch', DE],
  ] as const)(
    'after an offer, "%s" is still a reply-language switch',
    (q, page) => {
      expect(planQuestion(q, page, true).action).toBe('language');
    },
  );

  it.each([
    ['Could you send me your address?', EN],
    ['Could you explain it in German?', EN],
    ['Kannst du mir die Hobbys von Timo nennen?', DE],
  ] as const)('after an offer, "%s" is not an edition follow-up', (q, page) => {
    expect(planQuestion(q, page, true).documents).toBeUndefined();
  });
});

describe('round 15: what language the CV is in is about the file', () => {
  it.each([
    ['What languages is your CV in?', EN, [EN, DE]],
    ['What language is the CV in?', EN, [EN, DE]],
    ['In which languages is your resume?', EN, [EN, DE]],
    ['In welchen Sprachen ist dein Lebenslauf?', DE, [DE, EN]],
    ['In welcher Sprache ist der Lebenslauf?', DE, [DE, EN]],
  ] as const)(
    '%s is a file-only request that says where it is published',
    (q, page, documents) => {
      expect(cvRequest(q, page)).toEqual({
        documents,
        languages: true,
      });
    },
  );

  it.each([
    ["Which languages are listed on Timo's CV?", EN],
    ['What languages does the CV list?', EN],
    ['Which languages does the CV say he speaks?', EN],
    ['Welche Sprachen stehen im Lebenslauf?', DE],
    ['Welche Sprachkenntnisse hat Timo laut Lebenslauf?', DE],
  ] as const)('%s stays a question about the content', (q, page) => {
    const request = cvRequest(q, page);
    expect(request?.languages).toBeUndefined();
    expect(request?.fact).toBeTruthy();
  });

  it('a plain edition request gets no languages line', () => {
    expect(cvRequest('Download the English version of the CV', DE)).toEqual({
      documents: [EN, DE],
    });
  });

  it.each([
    ['index', 'What languages is your CV in?', EN, [EN, DE]],
    ['local', 'In welchen Sprachen ist dein Lebenslauf?', DE, [DE, EN]],
  ] as const)(
    '%s: "%s" says English and German, links both, loads no index, no gateway',
    async (mode, question, page, documents) => {
      const { window, ask, gateway, contentLoads } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.text).toContain(LEAD[page]);
        expect(reply.text.endsWith(PUBLISHED_IN[page])).toBe(true);
        expect(reply.text).not.toContain(fact(SPOKEN).answer[page]);
        expect(reply.text).not.toContain('Offline.');
        expect(reply.hrefs).toEqual(files(...documents));
        expect(gateway).toEqual([]);
        expect(contentLoads).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(SPOKEN_ASKS)(
    'control: "%s" still reaches the spoken-languages fact',
    async (question, page) => {
      const { window, ask } = chat(page, 'index');
      try {
        const reply = await ask(question);
        expect(reply.text).toContain(fact(SPOKEN).answer[page]);
        expect(reply.hrefs).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

describe('round 15: the chat answers the follow-ups locally', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [
      'index',
      'Send me the CV',
      'Could you send it in German?',
      EN,
      [DE, EN],
      false,
    ],
    [
      'local',
      'Send me the CV',
      'Could you give me a copy in German?',
      EN,
      [DE, EN],
      false,
    ],
    [
      'index',
      'Lebenslauf bitte',
      'Kannst du ihn mir bitte auf Deutsch schicken?',
      DE,
      [DE, EN],
      false,
    ],
    ['local', 'Send me the CV', 'In Nepali, please', EN, [EN, DE], true],
    [
      'index',
      'Lebenslauf bitte',
      'Kannst du ihn mir auf Nepalesisch schicken?',
      DE,
      [DE, EN],
      true,
    ],
    ['local', 'Send me the CV', 'Send me the CV in Nepali', EN, [EN, DE], true],
    [
      'index',
      'Lebenslauf bitte',
      'Schick mir den Lebenslauf auf Nepalesisch',
      DE,
      [DE, EN],
      true,
    ],
  ] as const)(
    '%s: after "%s", "%s" links both files in order, no gateway',
    async (mode, first, followUp, page, documents, notice) => {
      const { window, ask, gateway, contentLoads } = chat(page, mode);
      try {
        await ask(first);
        const reply = await ask(followUp);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text.startsWith(LEAD[page])).toBe(true);
        expect(reply.text.endsWith(ONLY_EN_DE[page])).toBe(notice);
        expect(reply.text).not.toContain('Offline.');
        expect(gateway).toEqual([]);
        expect(contentLoads).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['Could you send it in German?', EN],
    ['In Nepali, please', EN],
    ['Kannst du ihn mir bitte auf Deutsch schicken?', DE],
  ] as const)(
    'control: without an offer "%s" shows no files',
    async (question, page) => {
      const { window, ask } = chat(page, 'local');
      try {
        expect((await ask(question)).hrefs).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['Answer in German', EN, /auf Deutsch/],
    ['Antworte auf Englisch', DE, /in English/],
  ] as const)(
    'control: after an offer "%s" only switches the reply language',
    async (question, page, ack) => {
      const { window, ask, gateway } = chat(page, 'index');
      try {
        await ask('Send me the CV');
        const reply = await ask(question);
        expect(reply.hrefs).toEqual([]);
        expect(reply.text).toMatch(ack);
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

// Round 16: an edition slot is a language NAME (EN/DE table), never "any word
// after in/auf".
describe('round 16: only language names are edition slots', () => {
  it.each([
    ['Can I view the English CV in my browser?', EN, [EN, DE]],
    ['Kann ich den deutschen Lebenslauf auf meinem Handy lesen?', DE, [DE, EN]],
    ['Send me the CV in PDF', EN, [EN, DE]],
    ['Send me the CV in the evening', EN, [EN, DE]],
    ['Schick mir den Lebenslauf auf Papier', DE, [DE, EN]],
    ['Schick mir den Lebenslauf in Kürze', DE, [DE, EN]],
    ['Can I read the German CV on my phone?', EN, [DE, EN]],
  ] as const)(
    '%s offers the files with no notice',
    (question, page, documents) => {
      expect(cvRequest(question, page)).toEqual({ documents });
    },
  );

  it.each([
    ['Can I have the Nepali CV?', EN, [EN, DE]],
    ['Send me the Nepali version of your resume', DE, [DE, EN]],
    ['Send me the CV in Nepali', EN, [EN, DE]],
    ['Kann ich den nepalesischen Lebenslauf haben?', DE, [DE, EN]],
    ['Schick mir den Lebenslauf auf Nepalesisch', EN, [EN, DE]],
    ['Send me the CV in Haitian Creole', EN, [EN, DE]],
    ['Send me the CV in Māori', EN, [EN, DE]],
    ['Send me the Swiss German CV', DE, [DE, EN]],
  ] as const)(
    '%s offers the files with the notice',
    (question, page, documents) => {
      expect(cvRequest(question, page)).toEqual({
        documents,
        unavailable: true,
      });
    },
  );

  it.each([
    ['Could you send me the Nepali one?', EN, [EN, DE]],
    ['The Nepali one, please', DE, [DE, EN]],
    ['Kannst du mir den nepalesischen schicken?', DE, [DE, EN]],
    ['Den nepalesischen bitte', EN, [EN, DE]],
  ] as const)(
    'after an offer, "%s" is a request with the notice',
    (question, page, documents) => {
      const plan = planQuestion(question, page, true);
      expect(plan.action).toBe('document');
      expect(plan.documents).toEqual(documents);
      expect(plan.unavailable).toBe(true);
      expect(planQuestion(question, page, false).documents).toBeUndefined();
    },
  );

  it.each([
    ['Could you send it in my browser?', EN],
    ['Auf meinem Handy bitte', DE],
    ['In the evening, please', EN],
  ] as const)('after an offer, "%s" is no edition', (question, page) => {
    expect(planQuestion(question, page, true).documents).toBeUndefined();
  });

  it.each([
    [
      'index',
      'Send me the CV',
      'Could you send me the Nepali one?',
      EN,
      [EN, DE],
    ],
    [
      'local',
      'Send me the CV',
      'Could you send me the Nepali one?',
      EN,
      [EN, DE],
    ],
    [
      'index',
      'Lebenslauf bitte',
      'Kannst du mir den nepalesischen schicken?',
      DE,
      [DE, EN],
    ],
    ['local', 'Lebenslauf bitte', 'Den nepalesischen bitte', DE, [DE, EN]],
    ['index', 'Send me the CV', 'Can I have the Nepali CV?', EN, [EN, DE]],
    [
      'local',
      'Lebenslauf bitte',
      'Kann ich den nepalesischen Lebenslauf haben?',
      DE,
      [DE, EN],
    ],
  ] as const)(
    '%s: after "%s", "%s" links both files with the notice, no gateway',
    async (mode, first, question, page, documents) => {
      const { window, ask, gateway, contentLoads } = chat(page, mode);
      try {
        await ask(first);
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text.endsWith(ONLY_EN_DE[page])).toBe(true);
        expect(reply.text).not.toContain('Offline.');
        expect(gateway).toEqual([]);
        expect(contentLoads).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['index', 'Can I view the English CV in my browser?', EN, [EN, DE]],
    [
      'local',
      'Kann ich den deutschen Lebenslauf auf meinem Handy lesen?',
      DE,
      [DE, EN],
    ],
    ['local', 'Send me the CV in PDF', EN, [EN, DE]],
  ] as const)(
    '%s: "%s" shows the links and no notice, no gateway',
    async (mode, question, page, documents) => {
      const { window, ask, gateway, contentLoads } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text).not.toContain(ONLY_EN_DE[page]);
        expect(gateway).toEqual([]);
        expect(contentLoads).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each([
    ['index', 'Can I have the Nepali CV?', EN],
    ['local', 'Kann ich den nepalesischen Lebenslauf haben?', DE],
  ] as const)(
    '%s: first turn "%s" shows the notice',
    async (mode, question, page) => {
      const { window, ask, gateway } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.text.endsWith(ONLY_EN_DE[page])).toBe(true);
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('control: with no offer, "the Nepali one" shows no files', async () => {
    const { window, ask } = chat(EN, 'local');
    try {
      expect((await ask('Could you send me the Nepali one?')).hrefs).toEqual(
        [],
      );
    } finally {
      await window.happyDOM.close();
    }
  });
});

// Round 17: a language is bound to the edition slot ("<lang> CV/one/version",
// "in/auf <lang>"), never to an audience ("our German team").
describe('round 17: the language belongs to the edition slot', () => {
  it.each([
    // [question, page, offered files in order, unavailable notice]
    ['Please send the CV for our German team in English', DE, [EN, DE], false],
    ['Please send the CV for our English team in German', EN, [DE, EN], false],
    [
      'Für eine englische Firma hätte ich gern den deutschen Lebenslauf',
      EN,
      [DE, EN],
      false,
    ],
    [
      'Für ein deutsches Team hätte ich gern den englischen Lebenslauf',
      DE,
      [EN, DE],
      false,
    ],
    ['Can I have the English CV for our French team?', DE, [EN, DE], false],
    [
      'Kann ich den deutschen Lebenslauf für unser französisches Team haben?',
      EN,
      [DE, EN],
      false,
    ],
    ['Can I have the German CV for our Spanish office?', EN, [DE, EN], false],
    [
      'Kann ich den englischen Lebenslauf für unser spanisches Büro haben?',
      DE,
      [EN, DE],
      false,
    ],
    ['Can I have the CV for our French team in Danish?', EN, [EN, DE], true],
    [
      'Kann ich den Lebenslauf für unser deutsches Team auf Dänisch haben?',
      DE,
      [DE, EN],
      true,
    ],
    ['Send me the Danish CV for our English team', EN, [EN, DE], true],
    [
      'Schick mir den dänischen Lebenslauf für unsere deutsche Firma',
      DE,
      [DE, EN],
      true,
    ],
    ['A polished copy of your English CV', DE, [EN, DE], false],
    ['A polished copy of your CV', DE, [DE, EN], false],
    ['Eine polierte Kopie deines Lebenslaufs', EN, [EN, DE], false],
    ['Send me the CV for the Deutschland office', EN, [EN, DE], false],
    ['Send me the CV, my English teacher wants it', DE, [DE, EN], false],
    ['Send me the Polish CV', EN, [EN, DE], true],
    ['Schick mir den polnischen Lebenslauf', DE, [DE, EN], true],
  ] as const)('%s', (question, page, documents, unavailable) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(Boolean(request?.unavailable)).toBe(unavailable);
    expect(request?.fact).toBeUndefined();
  });

  it.each([
    'polished',
    'polite',
    'finished',
    'tonight',
    'tongues',
    'danger',
    'polierte',
    'italienische Küche',
    'Englischlehrer',
    'Deutschland',
    'Spanner',
    'Gerichte',
  ])('the ordinary word "%s" names no language', (word) => {
    expect(cvRequest(`Send me the ${word} CV`, EN)).toEqual({
      documents: [EN, DE],
    });
  });

  it.each([
    [
      'index',
      'Please send the CV for our German team in English',
      DE,
      [EN, DE],
      false,
    ],
    [
      'local',
      'Für eine englische Firma hätte ich gern den deutschen Lebenslauf',
      EN,
      [DE, EN],
      false,
    ],
    [
      'index',
      'Can I have the English CV for our French team?',
      DE,
      [EN, DE],
      false,
    ],
    ['local', 'A polished copy of your English CV', DE, [EN, DE], false],
    [
      'local',
      'Can I have the German CV for our Spanish office?',
      EN,
      [DE, EN],
      false,
    ],
    [
      'index',
      'Can I have the CV for our French team in Danish?',
      EN,
      [EN, DE],
      true,
    ],
  ] as const)(
    '%s: "%s" links in order, right notice, no gateway',
    async (mode, question, page, documents, notice) => {
      const { window, ask, gateway, contentLoads } = chat(page, mode);
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(...documents));
        expect(reply.text.endsWith(ONLY_EN_DE[page])).toBe(notice);
        expect(reply.text).not.toContain('Offline.');
        expect(gateway).toEqual([]);
        expect(contentLoads).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

describe('round 20: compact language adjectives and translation requests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    // [question, page, offered files in order, unavailable notice]
    ['Send me the German-language CV', EN, [DE, EN], false],
    ['Send me the German language CV', EN, [DE, EN], false],
    ['Send me the English-language resume', DE, [EN, DE], false],
    ['Schick mir den deutschsprachigen Lebenslauf', EN, [DE, EN], false],
    ['Schick mir den englischsprachigen Lebenslauf', DE, [EN, DE], false],
    [
      'Ich hätte gern die englischsprachige Version des Lebenslaufs',
      DE,
      [EN, DE],
      false,
    ],
    ['Send me the Japanese-language CV', EN, [EN, DE], true],
    ['Schick mir den japanischsprachigen Lebenslauf', DE, [DE, EN], true],
    ['Can you translate your CV into Japanese?', EN, [EN, DE], true],
    ['Please send me a Japanese translation of your CV', DE, [DE, EN], true],
    ['Übersetze den Lebenslauf ins Japanische', DE, [DE, EN], true],
    [
      'Ich hätte gern eine japanische Übersetzung des Lebenslaufs',
      EN,
      [EN, DE],
      true,
    ],
    ['Can you translate the CV into German?', EN, [DE, EN], false],
    ['Übersetze den Lebenslauf ins Englische', DE, [EN, DE], false],
    // Controls: a language that describes a team, company or office is no slot.
    ['Send me the CV, our German-language team wants it', EN, [EN, DE], false],
    [
      'Schick mir den Lebenslauf für unsere englischsprachige Firma',
      DE,
      [DE, EN],
      false,
    ],
    ['Send me the CV for our Japanese-language office', EN, [EN, DE], false],
    [
      'Schick mir den Lebenslauf für unser deutschsprachiges Team',
      EN,
      [EN, DE],
      false,
    ],
    ['Do you translate the CV for our Japanese team?', EN, [EN, DE], false],
    [
      'Übersetzt ihr den Lebenslauf für unser japanisches Team?',
      DE,
      [DE, EN],
      false,
    ],
    ['Send me the CV, my German-speaking colleague asked', EN, [EN, DE], false],
  ] as const)('%s', (question, page, documents, unavailable) => {
    const request = cvRequest(question, page);
    expect(request?.documents).toEqual(documents);
    expect(Boolean(request?.unavailable)).toBe(unavailable);
    expect(request?.fact).toBeUndefined();
  });

  it.each([
    ['Send me the German-language CV', EN, [DE, EN], null],
    ['Schick mir den englischsprachigen Lebenslauf', DE, [EN, DE], null],
    [
      'Can you translate your CV into Japanese?',
      EN,
      [EN, DE],
      /English and German only/,
    ],
    [
      'Übersetze den Lebenslauf ins Japanische',
      DE,
      [DE, EN],
      /nur auf Englisch und Deutsch/,
    ],
  ] as const)(
    'the chat shows the links in order, the note, and calls no model: %s',
    async (question, page, documents, note) => {
      const { window, ask, gateway } = chat(page, 'local');
      try {
        const reply = await ask(question);
        expect(reply.hrefs).toEqual(files(...documents));
        if (note) expect(reply.text).toMatch(note);
        else
          expect(reply.text).not.toMatch(
            /English and German only|nur auf Englisch/,
          );
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
