import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '../../i18n';
import { CV_DOWNLOADS } from '../../data/cv';
import { cvLanguageSwitch } from './cv-download';
import { setupAskWork } from './browser';
import { MAX_QUESTION } from './catalog';

const SPOTIFY_HREF = '/projects/spotify-stats-tracker/';
const SPOTIFY_PROMPT = 'Where can I see Python you actually wrote?';
const ERROR_TEXT: Record<Locale, string> = {
  en: 'Too long (en).',
  de: 'Zu lang (de).',
};
const OVER_LIMIT = [MAX_QUESTION + 1, MAX_QUESTION + 2];

function chat(
  lang: Locale = 'en',
  staticMarkup = '',
  beforeSetup?: (window: Window) => void,
) {
  const window = new Window({ url: 'http://127.0.0.1:4511/' });
  const gateway: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('/ask-content-'))
        return Response.json({ locale: lang, pages: [] });
      gateway.push(url);
      return new Response(null, { status: 503 });
    }),
  );
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = lang;
  window.document.body.innerHTML = `<section data-mode="index" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea id="ask-question" aria-describedby="hint"></textarea><button type="submit">Ask</button><p id="ask-work-error" data-ask-validation></p></form><button type="button" data-ask-reset>New</button><div data-ask-starters hidden><button type="button" data-ask-prompt="${SPOTIFY_PROMPT}">SpotifyTracker</button></div><div data-ask-static-examples>${staticMarkup}</div></section>`;
  const panel = window.document.querySelector(
    'section',
  )! as unknown as HTMLElement;
  panel.dataset.messages = JSON.stringify({
    wait: '…',
    length: ERROR_TEXT[lang],
    topic: 'Talking about {subject}',
    speakerYou: 'You',
    speakerAsk: 'Ask',
  });
  panel.dataset.askOtherMessages = JSON.stringify({
    wait: '…',
    length: ERROR_TEXT[lang === 'en' ? 'de' : 'en'],
    topic: 'Gespräch über {subject}',
    speakerYou: 'Du',
    speakerAsk: 'Fragen',
  });
  beforeSetup?.(window);
  setupAskWork(panel);
  const replies = () => [...panel.querySelectorAll('[data-ask-reply]')];
  const input = panel.querySelector('textarea')!;
  const submit = (question: string) => {
    input.value = question;
    panel
      .querySelector('form')!
      .dispatchEvent(new window.Event('submit') as unknown as Event);
  };
  const ask = async (question: string) => {
    const before = replies().length;
    submit(question);
    await vi.waitFor(() => expect(replies()).toHaveLength(before + 1));
    return replies()[before]!;
  };
  const files = (reply: Element) =>
    [...reply.querySelectorAll('a[download]')].map((link) => [
      link.getAttribute('href'),
      link.textContent,
    ]);
  const chips = () =>
    [...panel.querySelectorAll('[data-ask-actions] button')].map(
      (button) => button.textContent,
    );
  return { window, panel, input, submit, ask, files, chips, gateway };
}

describe('cvLanguageSwitch', () => {
  it.each([
    ['And in English?', ['de'], ['en']],
    ['und auf Deutsch?', ['en'], ['de']],
    ['And in German?', ['en'], ['de']],
    ['Und auf Englisch?', ['de'], ['en']],
    ['the other one', ['de'], ['en']],
    ['die andere', ['en'], ['de']],
    ['both', ['en'], ['en', 'de']],
    ['beide', ['de'], ['en', 'de']],
    ['And in English?', ['en', 'de'], ['en']],
  ])('%j after %j gives %j', (question, previous, expected) => {
    expect(cvLanguageSwitch(question, previous as Locale[])).toEqual(expected);
  });

  it.each([
    'And in English?',
    'What does the CV say?',
    'And what about Spotify?',
    'Does Timo speak English?',
  ])('does not switch %j without a previous document or intent', (question) => {
    expect(
      cvLanguageSwitch(
        question,
        question === 'And in English?' ? undefined : ['de'],
      ),
    ).toBeNull();
  });
});

describe('presented turns', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[Locale, string, string[], string]>([
    [
      'en',
      'Download both CVs',
      ['Download PDF (English)', 'Download PDF (German)'],
      'What was your last answer?',
    ],
    [
      'de',
      'Lade beide Lebensläufe herunter',
      ['PDF herunterladen (Englisch)', 'PDF herunterladen (Deutsch)'],
      'Was war deine letzte Antwort?',
    ],
  ])(
    'recall keeps both CV files (%s)',
    async (lang, request, labels, recall) => {
      const { window, ask, files, gateway } = chat(lang);
      try {
        const first = await ask(request);
        const expected = [
          [CV_DOWNLOADS.en, labels[0]],
          [CV_DOWNLOADS.de, labels[1]],
        ];
        expect(files(first)).toEqual(expected);
        expect(files(await ask(recall))).toEqual(expected);
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each<[Locale, string, string, string, string[]]>([
    [
      'en',
      'Download the German CV',
      'And in English?',
      CV_DOWNLOADS.en,
      ['Download PDF (English)'],
    ],
    [
      'de',
      'Lade den englischen Lebenslauf herunter',
      'Und auf Deutsch?',
      CV_DOWNLOADS.de,
      ['PDF herunterladen (Deutsch)'],
    ],
  ])(
    'Spotify → CV → language switch gives the other file (%s)',
    async (lang, request, switchTo, href, labels) => {
      const { window, panel, ask, files, chips, gateway } = chat(lang);
      try {
        await ask(SPOTIFY_PROMPT);
        expect(chips().length).toBeGreaterThan(0);
        await ask(request);
        expect(chips()).not.toContain('SpotifyTracker');
        expect(
          panel.querySelector('[data-ask-actions]')?.textContent,
        ).not.toMatch(/Spotify|listening|Hörverlauf/i);
        const switched = await ask(switchTo);
        expect(files(switched)).toEqual([[href, labels[0]]]);
        expect(switched.querySelector('details')).toBeNull();
        expect(panel.querySelector('details')).toBeNull();
        expect(gateway).toEqual([]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('a CV turn clears the topic and the Spotify suggestions', async () => {
    const { window, panel, ask, chips } = chat('en');
    try {
      await ask(SPOTIFY_PROMPT);
      expect(panel.querySelector('[data-ask-topic]')).toBeDefined();
      await ask('Download the English CV');
      expect(chips().join(' ')).not.toMatch(/Spotify|listening|Python/i);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('an acknowledgement keeps the CV record for a later switch', async () => {
    const { window, ask, files } = chat('en');
    try {
      await ask('Download the German CV');
      await ask('Thanks');
      expect(files(await ask('And in English?'))).toEqual([
        [CV_DOWNLOADS.en, 'Download PDF (English)'],
      ]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('a later fact turn ends the CV switch', async () => {
    const { window, ask, files } = chat('en');
    try {
      await ask('Download the German CV');
      await ask(SPOTIFY_PROMPT);
      expect(files(await ask('And in English?'))).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('field errors (UX-4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<Locale>(['en', 'de'])(
    'uses the site locale %s even after an answer in the other language',
    async (lang) => {
      const { window, input, submit, ask } = chat(lang);
      try {
        await ask(
          lang === 'en'
            ? 'Lade den deutschen Lebenslauf herunter'
            : 'Download the English CV',
        );
        submit('a'.repeat(MAX_QUESTION + 1));
        expect(
          window.document.querySelector('[data-ask-validation]')?.textContent,
        ).toBe(ERROR_TEXT[lang]);
        expect(input.getAttribute('aria-invalid')).toBe('true');
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it.each<Locale>(['en', 'de'])(
    'keeps the error while the edit is still invalid and clears it when valid (%s)',
    (lang) => {
      const { window, input, submit } = chat(lang);
      try {
        const error = window.document.querySelector('[data-ask-validation]')!;
        submit('a'.repeat(MAX_QUESTION + 1));
        for (const length of OVER_LIMIT) {
          input.value = 'a'.repeat(length);
          input.dispatchEvent(new window.Event('input') as unknown as Event);
          expect(error.textContent).toBe(ERROR_TEXT[lang]);
          expect(input.getAttribute('aria-invalid')).toBe('true');
          expect(input.getAttribute('aria-describedby')).toContain(error.id);
        }
        input.value = 'a'.repeat(MAX_QUESTION);
        input.dispatchEvent(new window.Event('input') as unknown as Event);
        expect(error.textContent).toBe('');
        expect(input.hasAttribute('aria-invalid')).toBe(false);
        expect(input.getAttribute('aria-describedby')).toBe('hint');
      } finally {
        void window.happyDOM.close();
      }
    },
  );

  it('keeps the error for an emptied field and clears it for text', () => {
    const { window, input, submit } = chat('en');
    try {
      const error = window.document.querySelector('[data-ask-validation]')!;
      submit('   ');
      expect(error.textContent).toBe(ERROR_TEXT.en);
      input.value = '  ';
      input.dispatchEvent(new window.Event('input') as unknown as Event);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      input.value = 'Hi';
      input.dispatchEvent(new window.Event('input') as unknown as Event);
      expect(error.textContent).toBe('');
    } finally {
      void window.happyDOM.close();
    }
  });
});

describe('static examples on enhancement (UX-3)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const examples = `<details open id="example"><summary>Example</summary><p>Answer</p><a id="cite" href="${SPOTIFY_HREF}">Source</a></details>`;

  it('leaves an opened example and the focused citation alone', () => {
    const { window, panel } = chat('en', examples, (win) =>
      (win.document.querySelector('#cite') as unknown as HTMLElement).focus(),
    );
    try {
      const cite = window.document.querySelector(
        '#cite',
      ) as unknown as HTMLElement;
      const staticBlock = panel.querySelector<HTMLElement>(
        '[data-ask-static-examples]',
      )!;
      expect(staticBlock.hidden).toBe(false);
      expect(window.document.activeElement).toBe(cite);
      expect(
        panel.querySelector('[data-ask-starters]')?.hasAttribute('hidden'),
      ).toBe(true);
    } finally {
      void window.happyDOM.close();
    }
  });

  it('keeps the opened example until the visitor explicitly switches', () => {
    const { window, panel, input } = chat('en', examples);
    try {
      expect(
        panel.querySelector<HTMLElement>('[data-ask-static-examples]')!.hidden,
      ).toBe(false);
      const staticBlock = panel.querySelector<HTMLElement>(
        '[data-ask-static-examples]',
      )!;
      input.focus();
      expect(staticBlock.hidden).toBe(true);
      expect(
        panel.querySelector('[data-ask-starters]')?.hasAttribute('hidden'),
      ).toBe(false);
    } finally {
      void window.happyDOM.close();
    }
  });

  it('still hides closed static examples at once', () => {
    const { window, panel } = chat('en', examples.replace(' open', ''));
    try {
      expect(
        panel.querySelector<HTMLElement>('[data-ask-static-examples]')!.hidden,
      ).toBe(true);
      expect(
        panel.querySelector('[data-ask-starters]')?.hasAttribute('hidden'),
      ).toBe(false);
    } finally {
      void window.happyDOM.close();
    }
  });
});
