import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  askModel,
  prepareQuestion,
  type SelectFacts,
} from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, sourcePage } from './catalog';
import { setupAskWork } from './browser';

const SIGNAL_MS = 1_000;
const MISSING = 'additional-question';
const WEBSITE = 'portfolio-website-architecture';
const COMPARE = 'spotify-compare-performance';
const TUTTO = 'tutto-modes';
const ABACUS = 'abacus-workflow';
const fact = (id: string) => facts.find((entry) => entry.id === id)!;

// A fact clause is complete only when the evidence supports the requested
// relation and its premise ("include backups", "require a subscription",
// "independently verified"), whatever the question form. Each pair asks the
// same unsupported premise as a yes/no and as a why/how question.
const unsupported: readonly (readonly [string, string, Locale, string])[] = [
  [
    'Does the hosting for this website include backups?',
    'Why does the hosting for this website include backups?',
    'en',
    WEBSITE,
  ],
  [
    'Enthält das Hosting dieser Website Backups?',
    'Warum braucht das Hosting für diese Website Backups?',
    'de',
    WEBSITE,
  ],
  [
    "Does Tutto's online mode require a subscription?",
    "Why does Tutto's online mode require a subscription?",
    'en',
    TUTTO,
  ],
  [
    'Benötigt der Online-Modus von Tutto ein Abo?',
    'Warum benötigt der Online-Modus von Tutto ein Abo?',
    'de',
    TUTTO,
  ],
  [
    'Was the SpotifyTracker Compare view benchmark independently verified?',
    'Why was the SpotifyTracker Compare view benchmark independently verified?',
    'en',
    COMPARE,
  ],
  [
    'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'Warum wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'de',
    COMPARE,
  ],
  [
    'Does the hosting for this website include backups?',
    'How does the hosting for this website include backups?',
    'en',
    WEBSITE,
  ],
  [
    'Was the SpotifyTracker Compare view benchmark independently verified?',
    'How was the SpotifyTracker Compare view benchmark independently verified?',
    'en',
    COMPARE,
  ],
  [
    'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'Wie wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'de',
    COMPARE,
  ],
];

const supported: readonly (readonly [string, Locale, string])[] = [
  ['Is this website hosted on his own hardware?', 'en', WEBSITE],
  ['How is this website hosted?', 'en', WEBSITE],
  ['Wird diese Website auf seiner eigenen Hardware gehostet?', 'de', WEBSITE],
  ['Wie wird diese Website gehostet?', 'de', WEBSITE],
  [
    'Why did the SpotifyTracker Compare view get faster in the benchmark?',
    'en',
    COMPARE,
  ],
  [
    'Warum wurde die SpotifyTracker-Vergleichsansicht im Benchmark schneller?',
    'de',
    COMPARE,
  ],
];

const compounds: readonly (readonly [string, Locale])[] = [
  [
    'What does Timo do at Abacus? Was the SpotifyTracker Compare view benchmark independently verified?',
    'en',
  ],
  [
    'What does Timo do at Abacus? Why was the SpotifyTracker Compare view benchmark independently verified?',
    'en',
  ],
  [
    'Was macht Timo bei Abacus? Wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'de',
  ],
  [
    'Was macht Timo bei Abacus? Warum wurde der Benchmark der SpotifyTracker-Vergleichsansicht unabhängig überprüft?',
    'de',
  ],
];

const outcome = (question: string, locale: Locale) => {
  const fallback = prepareQuestion(question, locale).fallback;
  return {
    status: fallback.status,
    ids: fallback.claims.map(({ id }) => id),
    missing: 'missing' in fallback ? fallback.missing : undefined,
  };
};

async function gateway(question: string, locale: Locale, id: string) {
  const select: SelectFacts = vi.fn(async () => ({
    status: 'answer' as const,
    slots: [1],
  }));
  return askModel(
    select,
    question,
    locale,
    [fact(id)],
    AbortSignal.timeout(SIGNAL_MS),
  );
}

describe('the premise is checked in every question form', () => {
  const forms = unsupported.flatMap(([yesNo, wh, locale, id]) => [
    [yesNo, locale, id] as const,
    [wh, locale, id] as const,
  ]);

  // The gateway answers a reviewed shortcut with the same prepareQuestion, so
  // this is also its instant (zero model call) result.
  it.each(forms)(
    'shortcut: %s has no complete answer',
    (question, locale, id) => {
      const { status, ids } = outcome(question, locale);
      expect(status).not.toBe('answer');
      expect(ids).not.toContain(id);
    },
  );

  it.each(supported)('index: %s stays answered', (question, locale, id) => {
    expect(outcome(question, locale)).toEqual({
      status: 'answer',
      ids: [id],
      missing: undefined,
    });
  });

  it.each([
    ['Why is this website hosted on his own hardware?', 'en'],
    ['Warum wird diese Website auf seiner eigenen Hardware gehostet?', 'de'],
  ] as const)(
    '%s: the fact says how, not why, so it shows the fact as partial',
    async (question, locale) => {
      const result = await gateway(question, locale, WEBSITE);
      expect(result?.status).toBe('partial');
      expect(result?.claims.map(({ id }) => id)).toEqual([WEBSITE]);
    },
  );

  it.each(supported)(
    'gateway: %s stays answered',
    async (question, locale, id) => {
      const result = await gateway(question, locale, id);
      expect(result?.status).toBe('answer');
      expect(result?.claims.map(({ id: claimed }) => claimed)).toEqual([id]);
    },
  );
});

describe('a compound keeps the answered clause and marks the premise gap', () => {
  it.each(compounds)('index: %s', (question, locale) => {
    expect(outcome(question, locale)).toEqual({
      status: 'partial',
      ids: [ABACUS],
      missing: MISSING,
    });
  });
});

describe('what the chat displays', () => {
  afterEach(() => vi.unstubAllGlobals());

  const pages = [
    ...new Set(
      facts
        .map(({ sourceId }) => sourcePage(sourceId))
        .filter((href) => href.endsWith('/')),
    ),
  ].map((href) => ({ href, title: href, overview: [], sections: [] }));

  async function reply(question: string, locale: Locale) {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) =>
        String(input).startsWith('/ask-content-')
          ? Response.json({ locale, pages })
          : new Response(null, { status: 503 }),
      ),
    );
    vi.stubGlobal('document', window.document);
    window.document.documentElement.lang = locale;
    window.document.body.innerHTML =
      '<section data-mode="index" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea></textarea><button type="submit">Ask</button><p data-ask-validation></p></form></section>';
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
    panel.querySelector('textarea')!.value = question;
    panel
      .querySelector('form')!
      .dispatchEvent(new window.Event('submit') as unknown as Event);
    await vi.waitFor(() =>
      expect(panel.querySelector('[data-ask-reply]')).not.toBeNull(),
    );
    await vi.waitFor(() =>
      expect(panel.querySelector('button')!.disabled).toBe(false),
    );
    const text = panel.querySelector('[data-ask-reply]')!.textContent ?? '';
    await window.happyDOM.close();
    return text;
  }

  it.each([
    ['Why does the hosting for this website include backups?', 'en', WEBSITE],
    ['Warum braucht das Hosting für diese Website Backups?', 'de', WEBSITE],
    ["Why does Tutto's online mode require a subscription?", 'en', TUTTO],
  ] as const)(
    'shows no unrelated fact for %s',
    async (question, locale, id) => {
      expect(await reply(question, locale)).not.toContain(
        fact(id).answer[locale],
      );
    },
  );

  it.each(supported)('shows the fact for %s', async (question, locale, id) => {
    expect(await reply(question, locale)).toContain(fact(id).answer[locale]);
  });
});
