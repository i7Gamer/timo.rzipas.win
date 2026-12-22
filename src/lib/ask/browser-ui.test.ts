import { Window } from 'happy-dom';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import AskWork from '../../components/AskWork.astro';
import { CV_DOWNLOADS } from '../../data/cv';
import { t, type Locale } from '../../i18n';
import { setupAskWork } from './browser';
import { factById, MAX_QUESTION, topics } from './catalog';
import { corpusVersion } from './version';

const html = {} as Record<Locale, string>;
beforeAll(async () => {
  const container = await AstroContainer.create();
  for (const locale of ['en', 'de'] as const)
    html[locale] = await container.renderToString(AskWork, {
      props: { locale },
    });
});

function installResizeObserver() {
  const callbacks: Array<() => void> = [];
  class FixtureResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      callbacks.push(() => callback([], this as unknown as ResizeObserver));
    }

    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FixtureResizeObserver);
  return callbacks;
}

describe('the rendered panel', () => {
  it('renders a native collapsed disclosure with controls and no-JS examples', async () => {
    const window = new Window();
    try {
      window.document.body.innerHTML = html.en;
      const details = window.document.querySelector(
        'details[data-ask-work]',
      ) as unknown as HTMLDetailsElement;
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')?.textContent).toContain(
        'Ask about Timo',
      );
      expect(
        details.querySelector('[data-ask-result]')?.getAttribute('aria-label'),
      ).toBe('Conversation with Ask about Timo');
      // The scrolling transcript is a keyboard stop, so text-only replies
      // can be scrolled with the keyboard and show the global focus ring.
      expect(
        details.querySelector('[data-ask-result]')?.getAttribute('tabindex'),
      ).toBe('0');
      const tools = Array.from(
        details.parentElement?.querySelectorAll(
          '[data-ask-window-tools] button',
        ) ?? [],
      );
      expect(
        tools.map((control) => control.getAttribute('aria-label')),
      ).toEqual(['Collapse conversation', 'Restore conversation']);
      expect(
        tools.every((control) => control.classList.contains('cursor-pointer')),
      ).toBe(true);
      const toolIcons = tools.map((control) => control.querySelector('svg')!);
      expect(
        toolIcons.every((icon) => icon.getAttribute('aria-hidden') === 'true'),
      ).toBe(true);
      expect(new Set(toolIcons.map((icon) => icon.innerHTML)).size).toBe(2);
      expect(details.querySelector('summary button')).toBeNull();
      expect(
        details.parentElement
          ?.querySelector('[data-ask-window-tools]')
          ?.hasAttribute('hidden'),
      ).toBe(true);
      expect(
        details.querySelector('[data-ask-static-examples]'),
      ).not.toBeNull();
      expect(
        details.querySelector('[data-ask-body]')?.hasAttribute('inert'),
      ).toBe(false);
    } finally {
      window.close();
    }
  });

  it('renders the German panel name and conversation label', async () => {
    const window = new Window();
    try {
      window.document.body.innerHTML = html.de;
      const details = window.document.querySelector(
        'details[data-ask-work]',
      ) as unknown as HTMLDetailsElement;
      expect(details.querySelector('summary')?.textContent).toContain(
        'Fragen zu Timo',
      );
      expect(
        details.querySelector('[data-ask-result]')?.getAttribute('aria-label'),
      ).toBe('Unterhaltung: Fragen zu Timo');
    } finally {
      window.close();
    }
  });

  it('answers every topic without script', () => {
    const window = new Window();
    try {
      for (const locale of ['en', 'de'] as const) {
        window.document.body.innerHTML = html[locale];
        const text = window.document.querySelector(
          '[data-ask-static-examples]',
        )!.textContent;
        for (const { question, factIds } of topics) {
          expect(text).toContain(question[locale]);
          for (const id of factIds)
            expect(text).toContain(factById(id)!.answer[locale]);
        }
      }
    } finally {
      window.close();
    }
  });
});

const window = new Window();
afterAll(() => window.close());
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

function open(locale: Locale = 'en') {
  window.document.documentElement.lang = locale;
  window.document.body.innerHTML = html[locale];
  const find = <T extends Element>(selector: string) =>
    window.document.querySelector(selector) as unknown as T;
  const all = (selector: string) =>
    Array.from(
      window.document.querySelectorAll(selector),
    ) as unknown as HTMLElement[];
  const panel = find<HTMLDetailsElement>('[data-ask-work]');
  setupAskWork(panel);
  const input = find<HTMLTextAreaElement>('textarea');
  return {
    panel,
    input,
    find,
    all,
    button: find<HTMLButtonElement>('[type="submit"]'),
    reset: find<HTMLButtonElement>('[data-ask-reset]'),
    actions: () => all('[data-ask-actions] button'),
    replies: () => all('[data-ask-reply]'),
    lastReply: () => all('[data-ask-reply]').at(-1)!,
    ask(question: string) {
      input.value = question;
      find<HTMLFormElement>('form').dispatchEvent(
        new window.Event('submit', { cancelable: true }) as unknown as Event,
      );
    },
  };
}

const answerWith = (factIds: string[], status = 'answer') =>
  Response.json({ status, factIds, corpusVersion });
const sent = (call = -1) =>
  JSON.parse(String(fetchMock.mock.calls.at(call)![1]!.body));
const texts = (nodes: HTMLElement[]) =>
  nodes.map(({ textContent }) => textContent);

describe('opening the chat', () => {
  it('shows the question field and the topics instead of the examples', () => {
    const { find, actions } = open();
    expect(find<HTMLFormElement>('form').hidden).toBe(false);
    expect(find<HTMLElement>('[data-ask-static-examples]').hidden).toBe(true);
    expect(texts(actions())).toEqual(topics.map(({ question }) => question.en));
  });

  it('collapses and restores the panel', () => {
    const { panel, find } = open();
    expect(find<HTMLElement>('[data-ask-window-tools]').hidden).toBe(false);
    const collapse = find<HTMLButtonElement>('[data-ask-collapse]');
    const restore = find<HTMLButtonElement>('[data-ask-restore]');
    expect(restore.getAttribute('aria-expanded')).toBe('false');
    restore.click();
    expect(panel.open).toBe(true);
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    collapse.click();
    expect(panel.open).toBe(false);
    expect(restore.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('an answer from the gateway', () => {
  it('shows the reviewed text and cites each source once', async () => {
    const ids = ['spotify-overview', 'myspeed-overview', 'spotify-accounts'];
    fetchMock.mockResolvedValue(answerWith(ids));
    const { ask, lastReply, panel, all } = open();
    ask('Tell me about your projects');
    await vi.waitFor(() =>
      expect(lastReply().querySelectorAll('p')).toHaveLength(ids.length),
    );
    expect(texts(Array.from(lastReply().querySelectorAll('p')))).toEqual(
      ids.map((id) => factById(id)!.answer.en),
    );
    expect(texts(Array.from(lastReply().querySelectorAll('a')))).toEqual([
      'MySpeed case study',
      'SpotifyTracker case study',
    ]);
    expect(panel.open).toBe(true);
    expect(texts(all('[data-ask-user]'))).toEqual([
      'Tell me about your projects',
    ]);
    expect(sent()).toEqual({
      question: 'Tell me about your projects',
      locale: 'en',
    });
  });

  it('answers in the language of the question', async () => {
    fetchMock.mockImplementation(async () => answerWith(['spotify-overview']));
    const { ask, lastReply, replies, button, all } = open('en');
    ask('Was kostet SpotifyTracker?');
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(sent().locale).toBe('de');
    expect(lastReply().lang).toBe('de');
    expect(lastReply().textContent).toContain(
      factById('spotify-overview')!.answer.de,
    );
    ask('Was SpotifyTracker a rewrite?');
    await vi.waitFor(() => expect(replies()).toHaveLength(2));
    expect(sent().locale).toBe('en');
    expect(all('[data-ask-user]')[1].lang).toBe('en');
  });

  it('keeps a language the visitor asked for', async () => {
    fetchMock.mockResolvedValue(answerWith(['spotify-overview']));
    const { ask, lastReply } = open('en');
    ask('Auf Deutsch bitte');
    expect(lastReply().lang).toBe('de');
    expect(fetchMock).not.toHaveBeenCalled();
    ask('What is SpotifyTracker?');
    await vi.waitFor(() => expect(sent().locale).toBe('de'));
  });

  it('sends the last four answered turns with a follow-up', async () => {
    fetchMock.mockImplementation(async () => answerWith(['tutto-coach']));
    const { ask, button } = open();
    ask('Thanks!');
    for (let turn = 1; turn <= 6; turn++) {
      ask(`What about number ${turn}?`);
      await vi.waitFor(() => expect(button.disabled).toBe(false));
    }
    expect(sent().history).toEqual(
      [2, 3, 4, 5].map((turn) => ({
        question: `What about number ${turn}?`,
        factIds: ['tutto-coach'],
      })),
    );
  });

  it('says so when an answer may be incomplete', async () => {
    fetchMock.mockResolvedValue(answerWith(['spotify-overview'], 'partial'));
    const { ask, lastReply } = open();
    ask('What is SpotifyTracker and what does it cost?');
    await vi.waitFor(() =>
      expect(lastReply().textContent).toContain(t('en', 'ask.partial')),
    );
  });

  it('says so when a fact is only the closest there is', async () => {
    fetchMock.mockResolvedValue(answerWith(['spotify-overview'], 'related'));
    const { ask, lastReply } = open();
    ask('Which Flask version does SpotifyTracker use?');
    await vi.waitFor(() =>
      expect(lastReply().firstElementChild!.textContent).toBe(
        t('en', 'ask.related'),
      ),
    );
    expect(lastReply().textContent).toContain(
      factById('spotify-overview')!.answer.en,
    );
  });

  it('offers the topics when the site has no answer', async () => {
    fetchMock.mockResolvedValue(answerWith([], 'unknown'));
    const { ask, lastReply, actions } = open();
    ask('What is his favourite colour?');
    await vi.waitFor(() => expect(actions()).toHaveLength(topics.length));
    expect(lastReply().querySelector('a')).toBeNull();
  });
});

describe('without the gateway', () => {
  const failures: [string, () => Promise<Response>, 'offline' | 'limited'][] = [
    [
      'is unreachable',
      () => Promise.reject(new TypeError('failed')),
      'offline',
    ],
    ['is down', async () => new Response('', { status: 503 }), 'offline'],
    [
      'is another version',
      async () =>
        Response.json({
          status: 'answer',
          factIds: ['tutto-coach'],
          corpusVersion: 'old',
        }),
      'offline',
    ],
    [
      'was asked too often',
      async () => new Response('', { status: 429 }),
      'limited',
    ],
  ];
  it.each(failures)(
    'keeps the question and offers a retry when it %s',
    async (_, respond, message) => {
      fetchMock.mockImplementationOnce(respond);
      const { ask, input, lastReply, actions } = open();
      ask('What is SpotifyTracker?');
      await vi.waitFor(() =>
        expect(lastReply().textContent).toBe(t('en', `ask.${message}`)),
      );
      expect(input.value).toBe('What is SpotifyTracker?');
      expect(texts(actions())).toEqual([
        t('en', 'ask.retry'),
        ...topics.map(({ question }) => question.en),
      ]);
      fetchMock.mockResolvedValueOnce(answerWith(['spotify-overview']));
      actions()[0].click();
      await vi.waitFor(() =>
        expect(lastReply().textContent).toContain(
          factById('spotify-overview')!.answer.en,
        ),
      );
      expect(sent()).not.toHaveProperty('history');
      expect(actions()).toEqual([]);
    },
  );

  it.each(['en', 'de'] as const)(
    'answers every topic in the page (%s)',
    (locale) => {
      const { actions, lastReply, reset } = open(locale);
      topics.forEach(({ question, factIds }, index) => {
        expect(actions()[index].textContent).toBe(question[locale]);
        actions()[index].click();
        for (const id of factIds)
          expect(lastReply().textContent).toContain(
            factById(id)!.answer[locale],
          );
        reset.click();
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('greets and hands out the CV in the page', () => {
    const { ask, lastReply } = open();
    ask('Hi!');
    expect(lastReply().textContent).toMatch(/Timo/);
    ask('Can I have the German CV?');
    const files = Array.from(lastReply().querySelectorAll('a'));
    expect(files.map((link) => link.getAttribute('href'))).toEqual([
      CV_DOWNLOADS.de,
      CV_DOWNLOADS.en,
    ]);
    expect(files.every((link) => link.hasAttribute('download'))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the question field', () => {
  it('explains an invalid question until it is valid', () => {
    const { ask, input, find } = open();
    const error = find<HTMLElement>('[data-ask-validation]');
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new window.Event('input') as unknown as Event);
    };
    ask('a'.repeat(MAX_QUESTION + 1));
    expect(error.textContent).toBe(t('en', 'ask.length'));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain(error.id);
    type('a'.repeat(MAX_QUESTION + 2));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    type('a'.repeat(MAX_QUESTION));
    expect(error.textContent).toBe('');
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(input.getAttribute('aria-describedby')).not.toContain(error.id);
    ask('   ');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('takes one question at a time', async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { ask, button, replies } = open();
    ask('What is SpotifyTracker?');
    expect(button.disabled).toBe(true);
    ask('And Tutto?');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(replies()).toHaveLength(1);
    answer(answerWith(['spotify-overview']));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });
});

describe('New chat', () => {
  it('drops a pending answer and everything before it', async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { ask, reset, replies, input, button, actions } = open('de');
    expect(reset.hidden).toBe(true);
    ask('Was ist SpotifyTracker?');
    expect(reset.hidden).toBe(false);
    reset.click();
    expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true);
    answer(answerWith(['spotify-overview']));
    await new Promise((resolve) => setTimeout(resolve));
    expect(replies()).toEqual([]);
    expect(input.value).toBe('');
    expect(button.disabled).toBe(false);
    expect(reset.hidden).toBe(true);
    expect(texts(actions())).toEqual(topics.map(({ question }) => question.de));
    fetchMock.mockResolvedValueOnce(answerWith(['tutto-coach']));
    ask('Was ist Tutto?');
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(sent()).not.toHaveProperty('history');
  });
});

describe('the transcript', () => {
  it('follows growing replies until the visitor scrolls up', () => {
    const callbacks = installResizeObserver();
    const { ask, find } = open();
    const output = find<HTMLElement>('[data-ask-result]');
    let scrollHeight = 500;
    Object.defineProperties(output, {
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, value: 100 },
    });
    ask('Thanks!');
    expect(output.scrollTop).toBe(500);
    scrollHeight = 760;
    callbacks[0]();
    expect(output.scrollTop).toBe(760);
    output.scrollTop = 0;
    output.dispatchEvent(new window.Event('scroll') as unknown as Event);
    scrollHeight = 920;
    callbacks[0]();
    expect(output.scrollTop).toBe(0);
    ask('Thank you!');
    expect(output.scrollTop).toBe(920);
  });
});
