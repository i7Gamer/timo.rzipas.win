import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import AskWork from '../../components/AskWork.astro';
import { CV_DOWNLOADS } from '../../data/cv';
import { t, type Locale } from '../../i18n';
import {
  MAX_QUESTION,
  catalogDownload,
  exceedsQuestionLimit,
  facts,
} from './catalog';
import { setupAskWork } from './browser';
import { cvDownloadRequest } from './cv-download';
import { questionLocale, socialReply } from './conversation';
import { loadOnFirstOpen } from './lazy-load';
import { TOPIC_PROMPTS } from './topics';

/** Gateway calls and every other request of a stubbed chat. */
function stubFetch(
  respond: (path: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) =>
    respond(String(input), init),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const emptyIndex = (path: string) =>
  /^\/ask-content-(?:en|de)\.json$/.test(path)
    ? Response.json({
        locale: path.includes('-de') ? 'de' : 'en',
        pages: [],
      })
    : undefined;
const gatewayDown = () => new Response(null, { status: 503 });

function chatPanel(
  window: Window,
  options: { lang?: Locale; mode?: 'local' | 'index' } = {},
) {
  const { lang = 'en', mode = 'local' } = options;
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = lang;
  window.document.body.innerHTML = `<section data-mode="${mode}" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea aria-describedby="ask-work-hint"></textarea><button type="submit">Ask</button><p data-ask-topic hidden></p><p id="ask-work-error" data-ask-validation></p></form><button type="button" data-ask-reset>New</button></section>`;
  const panel = window.document.querySelector('section')!;
  panel.dataset.messages = JSON.stringify({
    wait: 'Looking…',
    offline: 'Offline.',
    length: 'Too long.',
    topic: 'Talking about {subject}',
    speakerYou: 'You',
    speakerAsk: 'Ask',
  });
  panel.dataset.askOtherMessages = JSON.stringify({
    wait: 'Moment…',
    offline: 'Offline.',
    length: 'Zu lang.',
    topic: 'Gespräch über {subject}',
    speakerYou: 'Du',
    speakerAsk: 'Fragen',
  });
  setupAskWork(panel as unknown as HTMLElement);
  return panel as unknown as HTMLElement;
}

async function submit(window: Window, panel: HTMLElement, question: string) {
  const replies = panel.querySelectorAll('[data-ask-reply]').length;
  panel.querySelector('textarea')!.value = question;
  panel
    .querySelector('form')!
    .dispatchEvent(new window.Event('submit') as unknown as Event);
  await vi.waitFor(() =>
    expect(panel.querySelectorAll('[data-ask-reply]')).toHaveLength(
      replies + 1,
    ),
  );
  await vi.waitFor(() =>
    expect(panel.querySelector('button')!.disabled).toBe(false),
  );
  return panel.querySelectorAll('[data-ask-reply]')[replies]!;
}

const actionLabels = (panel: HTMLElement) =>
  Array.from(
    panel.querySelectorAll('[data-ask-actions] button'),
    (button) => button.textContent,
  );

describe('an acknowledgement keeps the offered choices (AC-3)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['OK', 'en'],
    ['okay', 'en'],
    ['Got it', 'en'],
    ['Verstanden', 'de'],
  ] as const)('%s has a social reply', (word, locale) => {
    expect(socialReply(word, locale)).toEqual(expect.any(String));
  });

  it.each([
    ['en', 'motivation', 'OK', 'both'],
    ['de', 'Motivation', 'Verstanden', 'Beides'],
  ] as const)(
    '%s: %j → %j → %j answers from the offered choices',
    async (locale, question, acknowledgement, pick) => {
      const window = new Window({ url: 'http://127.0.0.1:4511/' });
      try {
        const fetchMock = stubFetch(
          (path) => emptyIndex(path) ?? gatewayDown(),
        );
        const panel = chatPanel(window, { lang: locale });
        await submit(window, panel, question);
        const offered = actionLabels(panel);
        expect(offered.length).toBeGreaterThan(1);
        const calls = fetchMock.mock.calls.length;

        await submit(window, panel, acknowledgement);
        expect(actionLabels(panel)).toEqual(offered);
        expect(fetchMock.mock.calls).toHaveLength(calls);

        const reply = await submit(window, panel, pick);
        expect(reply.textContent).toContain(
          facts.find(({ id }) => id === 'homelab-motivation')!.answer[locale],
        );
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('clears the choices for a genuinely new question', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch((path) => emptyIndex(path) ?? gatewayDown());
      const panel = chatPanel(window);
      await submit(window, panel, 'motivation');
      await submit(window, panel, 'OK');
      await submit(window, panel, 'Who won the World Cup?');
      expect(actionLabels(panel)).not.toContain('Homelab');
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('a German verb-first question gets the German locale (AC-4)', () => {
  it.each([
    'Wurde diese Website mit Astro gebaut?',
    'Spricht Timo Deutsch?',
    'Lebt Timo in der Schweiz?',
    'Arbeitet Timo bei Abacus?',
    'Hatte Timo schon Erfahrung mit Rust?',
    'Gibt es Tests für Hearthcoil?',
  ])('%s', (question) => {
    expect(questionLocale(question, 'en')).toBe('de');
  });

  it.each([
    'Was this website built with Astro?',
    'Does Timo speak German?',
    'Pitch',
  ])('keeps %s on the fallback', (question) => {
    const english = questionLocale(question, 'en');
    expect(english).toBe('en');
    if (question === 'Pitch') expect(questionLocale(question, 'de')).toBe('de');
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['en', 'Wurde diese Website mit Astro gebaut?', 'de'],
    ['de', 'Was this website built with Astro?', 'en'],
  ] as const)(
    'a %s page looks %j up in %s',
    async (lang, question, expected) => {
      const window = new Window({ url: 'http://127.0.0.1:4511/' });
      try {
        const fetchMock = stubFetch(
          (path) => emptyIndex(path) ?? gatewayDown(),
        );
        const panel = chatPanel(window, { lang });
        const reply = await submit(window, panel, question);
        expect(reply.getAttribute('lang')).toBe(expected);
        expect(
          fetchMock.mock.calls.some(
            ([path]) => String(path) === `/ask-content-${expected}.json`,
          ),
        ).toBe(true);
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

describe('an explicit CV request is a direct action (UX-1)', () => {
  it.each([
    ['Download the German CV', ['de']],
    ['Gib mir den englischen Lebenslauf als PDF', ['en']],
    ['Send me the English resume PDF', ['en']],
    ['Lebenslauf auf Deutsch herunterladen', ['de']],
    ['Download the CV in English and German', ['en', 'de']],
    ['Beide Lebensläufe als PDF', ['en', 'de']],
    ['Download both CVs', ['en', 'de']],
  ] as const)('%s', (question, locales) => {
    expect(cvDownloadRequest(question)).toEqual(locales);
  });

  it.each([
    'Summarise the CV',
    'What does the German CV say about Abacus?',
    'Tell me about his education',
    'CV download',
    'cv',
    'Does he speak German?',
  ])('leaves %j to the ordinary route', (question) => {
    expect(cvDownloadRequest(question)).toBeNull();
  });

  it('only offers reviewed catalogue files', () => {
    for (const file of Object.values(CV_DOWNLOADS))
      expect(catalogDownload(file)).toBe(file);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['en', 'Download the German CV', ['de'], ['Download', 'German']],
    ['de', 'Gib mir den englischen Lebenslauf als PDF', ['en'], ['Englisch']],
    ['en', 'Download both CVs', ['en', 'de'], ['English', 'German']],
  ] as const)(
    'a %s page answers %j with the exact file and no request',
    async (lang, question, locales, labels) => {
      const window = new Window({ url: 'http://127.0.0.1:4511/' });
      try {
        const fetchMock = stubFetch(gatewayDown);
        const panel = chatPanel(window, { lang });
        const reply = await submit(window, panel, question);
        const links = Array.from(reply.querySelectorAll('a[download]'));
        expect(links.map((link) => link.getAttribute('href'))).toEqual(
          locales.map((locale) => CV_DOWNLOADS[locale]),
        );
        for (const label of labels) expect(reply.textContent).toContain(label);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        await window.happyDOM.close();
      }
    },
  );
});

describe('each turn names its speaker (UX-2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('labels both messages outside the reply body and the history', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      const bodies: string[] = [];
      stubFetch((path, init) => {
        if (path === '/api/ask') {
          bodies.push(String(init?.body));
          return gatewayDown();
        }
        return emptyIndex(path) ?? gatewayDown();
      });
      const panel = chatPanel(window);
      const first = await submit(window, panel, 'What can you do?');
      await submit(window, panel, 'Is he left-handed?');
      await submit(window, panel, 'And is he tall?');
      const speakers = Array.from(
        panel.querySelectorAll('[data-ask-speaker]'),
        (speaker) => speaker.textContent,
      );
      expect(speakers.slice(0, 2)).toEqual(['You', 'Ask']);
      expect(speakers).toHaveLength(6);
      expect(first.querySelector('[data-ask-speaker]')).toBeNull();
      expect(
        panel
          .querySelector('[data-ask-user]')
          ?.querySelector('[data-ask-speaker]'),
      ).toBeNull();
      for (const body of bodies) expect(body).not.toMatch(/"You"|Ask:/);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('labels in the language of the turn', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch((path) => emptyIndex(path) ?? gatewayDown());
      const panel = chatPanel(window);
      await submit(window, panel, 'Wurde diese Website mit Astro gebaut?');
      const speakers = panel.querySelectorAll('[data-ask-speaker]');
      expect(Array.from(speakers, (node) => node.textContent)).toEqual([
        'Du',
        'Fragen',
      ]);
      expect(Array.from(speakers, (node) => node.getAttribute('lang'))).toEqual(
        ['de', 'de'],
      );
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('keyboard focus follows the request (UX-3)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('moves focus to the field before the button is disabled, and not again', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      stubFetch(async (path) => {
        if (path === '/api/ask') {
          await gate;
          return gatewayDown();
        }
        return emptyIndex(path) ?? gatewayDown();
      });
      const panel = chatPanel(window);
      const button = panel.querySelector('button')!;
      const input = panel.querySelector('textarea')!;
      button.focus();
      expect(window.document.activeElement).toBe(button);
      input.value = 'Is he left-handed?';
      panel
        .querySelector('form')!
        .dispatchEvent(new window.Event('submit') as unknown as Event);
      await vi.waitFor(() => expect(button.disabled).toBe(true));
      expect(window.document.activeElement).toBe(input);

      // The visitor moves on while the answer is delayed: it is not stolen back.
      const reset = panel.querySelector<HTMLButtonElement>('[data-ask-reset]')!;
      reset.focus();
      expect(window.document.activeElement).toBe(reset);
      release();
    } finally {
      await window.happyDOM.close();
    }
  });

  it('keeps focus elsewhere when a typed submit never held the button', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch((path) => emptyIndex(path) ?? gatewayDown());
      const panel = chatPanel(window);
      const input = panel.querySelector('textarea')!;
      input.focus();
      await submit(window, panel, 'Is he left-handed?');
      expect(window.document.activeElement).toBe(input);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('controls speak the language of the turn (UX-4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tags the topic suggestions and the topic note', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch((path) => emptyIndex(path) ?? gatewayDown());
      const panel = chatPanel(window);
      await submit(window, panel, 'Ist er Linkshänder?');
      expect(actionLabels(panel)).toEqual([...TOPIC_PROMPTS.de]);
      for (const action of panel.querySelectorAll('[data-ask-actions] button'))
        expect(action.getAttribute('lang')).toBe('de');
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('the limit is checked in code points (UX-6)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['a'.repeat(MAX_QUESTION), false],
    ['a'.repeat(MAX_QUESTION + 1), true],
    ['😀'.repeat(MAX_QUESTION), false],
    ['😀'.repeat(MAX_QUESTION + 1), true],
  ])('exceedsQuestionLimit at %#', (text, over) => {
    expect(exceedsQuestionLimit(text)).toBe(over);
  });

  it.each([
    ['letters', 'a'],
    ['emoji', '😀'],
  ])('accepts 500 and refuses 501 %s with an inline error', async (_, unit) => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      const fetchMock = stubFetch((path) => emptyIndex(path) ?? gatewayDown());
      const panel = chatPanel(window);
      const input = panel.querySelector('textarea')!;
      const error = panel.querySelector('[data-ask-validation]')!;
      input.value = unit.repeat(MAX_QUESTION + 1);
      panel
        .querySelector('form')!
        .dispatchEvent(new window.Event('submit') as unknown as Event);
      expect(error.textContent).toBe('Too long.');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toContain(error.id);
      expect(error.id).not.toBe('');
      expect(panel.querySelectorAll('[data-ask-reply]')).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(input.value).toHaveLength(unit.length * (MAX_QUESTION + 1));

      input.value = unit.repeat(MAX_QUESTION);
      await submit(window, panel, input.value);
      expect(error.textContent).toBe('');
      expect(input.hasAttribute('aria-invalid')).toBe(false);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('the panel markup (UX-5, UX-6)', () => {
  async function render(locale: Locale, mode: 'local' | 'index') {
    const container = await AstroContainer.create();
    const html = await container.renderToString(AskWork, {
      props: { locale, mode },
    });
    const window = new Window();
    window.document.body.innerHTML = html;
    return window;
  }

  it.each([
    [
      'en',
      'Your question and selected earlier messages may be sent to Timo’s self-hosted server; leave out confidential information.',
    ],
    [
      'de',
      'Deine Frage und ausgewählte frühere Nachrichten können an Timos selbst gehosteten Server gesendet werden; lass vertrauliche Informationen weg.',
    ],
  ] as const)(
    'says in %s local mode where the question goes',
    async (locale, copy) => {
      const window = await render(locale, 'local');
      try {
        const note = window.document.querySelector('#ask-work-privacy')!;
        expect(note.textContent?.trim()).toBe(copy);
        expect(note.classList.contains('sr-only')).toBe(false);
        expect(
          window.document
            .querySelector('textarea')!
            .getAttribute('aria-describedby'),
        ).toContain('ask-work-privacy');
      } finally {
        window.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'says in %s index mode that nothing is sent',
    async (locale) => {
      const window = await render(locale, 'index');
      try {
        const note = window.document.querySelector('#ask-work-privacy')!;
        expect(note.textContent?.trim()).toBe(t(locale, 'ask.privacy.index'));
        expect(note.textContent).not.toMatch(/server/i);
      } finally {
        window.close();
      }
    },
  );

  it.each(['en', 'de'] as const)(
    'shows the limit and uses no maxlength in %s',
    async (locale) => {
      const window = await render(locale, 'local');
      try {
        const textarea = window.document.querySelector('textarea')!;
        expect(textarea.hasAttribute('maxlength')).toBe(false);
        const limit = window.document.querySelector('#ask-work-limit')!;
        expect(limit.textContent).toContain(String(MAX_QUESTION));
        expect(limit.classList.contains('sr-only')).toBe(false);
        expect(textarea.getAttribute('aria-describedby')).toContain(
          'ask-work-limit',
        );
        expect(window.document.querySelector('[data-ask-validation]')?.id).toBe(
          'ask-work-error',
        );
      } finally {
        window.close();
      }
    },
  );

  it('hands the chat the speaker labels in both languages', async () => {
    const window = await render('en', 'local');
    try {
      const own = JSON.parse(
        window.document
          .querySelector('[data-ask-work]')!
          .getAttribute('data-messages')!,
      );
      const other = JSON.parse(
        window.document
          .querySelector('[data-ask-work]')!
          .getAttribute('data-ask-other-messages')!,
      );
      expect([own.speakerYou, other.speakerYou]).toEqual(['You', 'Du']);
      expect(own.speakerAsk).toBeTruthy();
    } finally {
      window.close();
    }
  });
});

describe('the engine loads on the first open (UX-7)', () => {
  function disclosure() {
    const window = new Window();
    window.document.body.innerHTML =
      '<details><summary>Ask</summary></details>';
    const details = window.document.querySelector(
      'details',
    ) as unknown as HTMLDetailsElement;
    return { window, details };
  }
  const open = (details: HTMLDetailsElement, window: Window) => {
    details.open = true;
    details.dispatchEvent(new window.Event('toggle') as unknown as Event);
  };

  it('loads nothing while closed, then once however often it opens', async () => {
    const { window, details } = disclosure();
    const load = vi.fn(async () => {});
    loadOnFirstOpen(details, load);
    expect(load).not.toHaveBeenCalled();
    open(details, window);
    open(details, window);
    details.open = false;
    details.dispatchEvent(new window.Event('toggle') as unknown as Event);
    open(details, window);
    expect(load).toHaveBeenCalledTimes(1);
    window.close();
  });

  it('loads at once when the panel is already open', () => {
    const { window, details } = disclosure();
    details.open = true;
    const load = vi.fn(async () => {});
    loadOnFirstOpen(details, load);
    expect(load).toHaveBeenCalledTimes(1);
    window.close();
  });

  it('survives a chunk that fails to load', async () => {
    const { window, details } = disclosure();
    const load = vi.fn(async () => {
      throw new Error('chunk');
    });
    loadOnFirstOpen(details, load);
    expect(() => open(details, window)).not.toThrow();
    await Promise.resolve();
    open(details, window);
    expect(load).toHaveBeenCalledTimes(1);
    window.close();
  });
});
