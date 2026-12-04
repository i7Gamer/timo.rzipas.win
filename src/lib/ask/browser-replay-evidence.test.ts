import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '../../i18n';
import { setupAskWork } from './browser';

const EVIDENCE_LABEL = { en: 'Supporting excerpts', de: 'Belege' } as const;
const SPOTIFY_HREF = '/projects/spotify-stats-tracker/';
const MYSPEED_HREF = '/projects/myspeed/';
const HOMELAB_HREF = '/homelab/';
const HEARTHCOIL_HREF = '/projects/hearthcoil/';
const GATEWAY_DOWN = 503;
const PAGES = {
  en: [
    {
      href: SPOTIFY_HREF,
      title: 'SpotifyTracker',
      overview: [
        'SpotifyTracker serves multiple users from one self hosted server.',
        'It keeps the listening history of every account.',
        'Statistics are charted per user.',
      ],
      sections: [],
    },
    {
      href: MYSPEED_HREF,
      title: 'MySpeed',
      overview: ['MySpeed is a speed test tracker Timo forked.'],
      sections: [],
    },
    {
      href: HOMELAB_HREF,
      title: 'Homelab',
      overview: ['Timo runs a homelab.'],
      sections: [
        {
          heading: 'Local LLM',
          paragraphs: ['A local model runs on the GPU box.'],
        },
        {
          heading: 'Open WebUI',
          paragraphs: ['Open WebUI fronts the local models.'],
        },
      ],
    },
    {
      href: HEARTHCOIL_HREF,
      title: 'Hearthcoil',
      overview: ['Hearthcoil is a couch co-op game.'],
      sections: [],
    },
  ],
  de: [
    {
      href: SPOTIFY_HREF,
      title: 'SpotifyTracker',
      overview: [
        'SpotifyTracker bedient mehrere Nutzer von einem selbst gehosteten Server.',
        'Es speichert den Hörverlauf jedes Kontos.',
        'Statistiken werden pro Nutzer dargestellt.',
      ],
      sections: [],
    },
    {
      href: MYSPEED_HREF,
      title: 'MySpeed',
      overview: ['MySpeed ist ein Speedtest-Tracker, den Timo geforkt hat.'],
      sections: [],
    },
    {
      href: HOMELAB_HREF,
      title: 'Homelab',
      overview: ['Timo betreibt ein Homelab.'],
      sections: [
        {
          heading: 'Lokales Sprachmodell',
          paragraphs: ['Ein lokales Modell läuft auf dem GPU-Rechner.'],
        },
        {
          heading: 'Open WebUI',
          paragraphs: ['Open WebUI stellt die lokalen Modelle bereit.'],
        },
      ],
    },
    {
      href: HEARTHCOIL_HREF,
      title: 'Hearthcoil',
      overview: ['Hearthcoil ist ein Couch-Koop-Spiel.'],
      sections: [],
    },
  ],
};

/** An index-only chat on a page in the given language. */
async function chat(pageLocale: Locale) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const match = /^\/ask-content-(en|de)\.json$/.exec(String(input));
      return match
        ? Response.json({ locale: match[1], pages: PAGES[match[1] as Locale] })
        : new Response(null, { status: GATEWAY_DOWN });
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
    offline: 'Offline.',
    topic: 'Topic: {subject}',
    evidence: EVIDENCE_LABEL[pageLocale],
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
  return { window, ask };
}

/** The supporting excerpts of a reply: the text and the markup around them. */
const excerpts = (reply: Element) => ({
  texts: [...reply.querySelectorAll('[data-ask-evidence] p')].map(
    (part) => part.textContent,
  ),
  markup: [...reply.querySelectorAll('[data-ask-evidence]')].map(
    (block) => block.outerHTML,
  ),
});

const SEQUENCES = {
  en: {
    first: 'Tell me about SpotifyTracker',
    other: 'Tell me about MySpeed',
    back: 'Back to SpotifyTracker',
    recall: 'What was your first answer?',
  },
  de: {
    first: 'Was ist SpotifyTracker?',
    other: 'Was ist MySpeed?',
    back: 'Zurück zu SpotifyTracker',
    recall: 'Was war deine erste Antwort?',
  },
} as const;

describe('replayed answers keep their supporting excerpts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['en', 'de'] as const)(
    'control: the original %s answer shows excerpts',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(SEQUENCES[page].first);
        expect(excerpts(original).texts.length).toBeGreaterThan(0);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page a topic replay and its replay keep them',
    async (page) => {
      const { first, other, back } = SEQUENCES[page];
      const { window, ask } = await chat(page);
      try {
        const original = await ask(first);
        await ask(other);
        const restored = await ask(back);
        expect(excerpts(restored)).toEqual(excerpts(original));
        const again = await ask(back);
        expect(excerpts(again)).toEqual(excerpts(original));
        expect(restored.textContent).not.toBe('');
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page recalling the first answer, twice, keeps them',
    async (page) => {
      const { first, recall } = SEQUENCES[page];
      const { window, ask } = await chat(page);
      try {
        const original = await ask(first);
        const recalled = await ask(recall);
        expect(excerpts(recalled)).toEqual(excerpts(original));
        const again = await ask(recall);
        expect(excerpts(again)).toEqual(excerpts(original));
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('does not repeat the answer text in the excerpts', async () => {
    const { window, ask } = await chat('en');
    try {
      const { first, other, back } = SEQUENCES.en;
      const original = await ask(first);
      const lead = original.querySelector(':scope > p')!.textContent!;
      await ask(other);
      const restored = await ask(back);
      expect(restored.textContent!.split(lead)).toHaveLength(2);
      expect(excerpts(restored).texts).not.toContain(lead);
    } finally {
      await window.happyDOM.close();
    }
  });
});

/** Which passages sit under which source link, in order. */
const grouping = (reply: Element) =>
  [...reply.querySelectorAll('[data-ask-evidence]')].map((block) => ({
    source: block.previousElementSibling?.getAttribute('href'),
    passages: [...block.querySelectorAll('p')].map((part) => part.textContent),
    lang: block.closest('[lang]')?.getAttribute('lang'),
  }));

const AI = {
  en: {
    first: 'How does Timo use AI?',
    other: 'Tell me about MySpeed',
    back: 'Back to Homelab',
    recall: 'What was your first answer?',
  },
  de: {
    first: 'Wie nutzt Timo KI?',
    other: 'Was ist MySpeed?',
    back: 'Zurück zu Homelab',
    recall: 'Was war deine erste Antwort?',
  },
} as const;

describe('replayed answers keep which passages belong to which source', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['en', 'de'] as const)(
    'control: the original %s AI answer has one group per source',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(AI[page].first);
        const groups = grouping(original);
        expect(groups.map(({ source }) => source)).toEqual([
          HOMELAB_HREF,
          HEARTHCOIL_HREF,
        ]);
        expect(groups[0].passages).toHaveLength(2);
        expect(groups[1].passages).toHaveLength(1);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page first-answer recall and its replay keep the grouping',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(AI[page].first);
        const recalled = await ask(AI[page].recall);
        expect(grouping(recalled)).toEqual(grouping(original));
        expect(excerpts(recalled).markup).toEqual(excerpts(original).markup);
        const again = await ask(AI[page].recall);
        expect(grouping(again)).toEqual(grouping(original));
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page topic recall keeps the grouping, twice',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(AI[page].first);
        await ask(AI[page].other);
        const restored = await ask(AI[page].back);
        expect(grouping(restored)).toEqual(grouping(original));
        const again = await ask(AI[page].back);
        expect(grouping(again)).toEqual(grouping(original));
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

/** Which paragraphs stand directly with which cited source. */
const pairing = (reply: Element) =>
  [...reply.querySelectorAll('[data-ask-citation]')].map((link) => ({
    source: link.getAttribute('href'),
    paragraphs: [...(link.parentElement?.querySelectorAll(':scope > p') ?? [])]
      .map((part) => part.textContent)
      .filter(Boolean),
  }));

const COMPARE = {
  en: {
    first: 'Compare SpotifyTracker and MySpeed',
    other: 'Tell me about Homelab',
    back: 'Back to SpotifyTracker',
    recall: 'What was your first answer?',
  },
  de: {
    first: 'Vergleiche SpotifyTracker und MySpeed',
    other: 'Was ist Homelab?',
    back: 'Zurück zu SpotifyTracker',
    recall: 'Was war deine erste Antwort?',
  },
} as const;

describe('replayed comparisons keep each paragraph with its own link', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['en', 'de'] as const)(
    'control: the original %s comparison pairs paragraphs with links',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const pairs = pairing(await ask(COMPARE[page].first));
        expect(pairs).toHaveLength(2);
        for (const { paragraphs } of pairs) expect(paragraphs).toHaveLength(1);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page first-answer recall keeps the pairing, twice',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(COMPARE[page].first);
        const recalled = await ask(COMPARE[page].recall);
        expect(pairing(recalled)).toEqual(pairing(original));
        const again = await ask(COMPARE[page].recall);
        expect(pairing(again)).toEqual(pairing(original));
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page topic recall keeps the pairing, twice',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(COMPARE[page].first);
        await ask(COMPARE[page].other);
        const restored = await ask(COMPARE[page].back);
        expect(pairing(restored)).toEqual(pairing(original));
        const again = await ask(COMPARE[page].back);
        expect(pairing(again)).toEqual(pairing(original));
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

/** Everything a reader sees of a reply, and the sources it cites. */
const shown = (reply: Element) => ({
  text: reply.textContent,
  citations: [
    ...reply.querySelectorAll('[data-ask-citation], [data-ask-attribution]'),
  ].map((link) => [link.getAttribute('href'), link.textContent]),
});

const LAST = {
  en: 'What was your last answer?',
  de: 'Was war deine letzte Antwort?',
} as const;

describe('replayed comparisons show each paragraph exactly once', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['en', 'de'] as const)(
    'on a %s page the first answer is shown again unchanged, twice',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const original = await ask(COMPARE[page].first);
        const expected = shown(original);
        expect(expected.citations).toHaveLength(2);
        expect(shown(await ask(COMPARE[page].recall))).toEqual(expected);
        expect(shown(await ask(COMPARE[page].recall))).toEqual(expected);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page returning to the topic shows the answer unchanged, twice',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const expected = shown(await ask(COMPARE[page].first));
        await ask(COMPARE[page].other);
        expect(shown(await ask(COMPARE[page].back))).toEqual(expected);
        expect(shown(await ask(COMPARE[page].back))).toEqual(expected);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'on a %s page recalling the last answer, again and again, never grows it',
    async (page) => {
      const { window, ask } = await chat(page);
      try {
        const expected = shown(await ask(COMPARE[page].first));
        expect(shown(await ask(COMPARE[page].recall))).toEqual(expected);
        expect(shown(await ask(LAST[page]))).toEqual(expected);
        expect(shown(await ask(LAST[page]))).toEqual(expected);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});
