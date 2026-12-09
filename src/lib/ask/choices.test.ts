import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentAnswer, expandedSummaries, facts, normalize } from './catalog';
import { resolveChoice, unknownReply } from './conversation';
import { setupAskWork } from './browser';
import type { Locale } from '../../i18n';
import { profileQuestionChoices } from './reviewed-questions';
import { TOPIC_PROMPTS } from './topics';

const MOTIVATION = [
  {
    id: 'homelab',
    label: 'Homelab',
    names: ['Homelab'],
    ids: ['homelab-motivation'],
  },
  {
    id: 'projects',
    label: 'Projects',
    names: ['Projects', 'Projekte'],
    ids: ['portfolio-leisure'],
  },
] as const;

describe('clarification choices', () => {
  it.each([
    ['en', 'motivation', ['Homelab', 'Projects']],
    ['de', 'motivation', ['Homelab', 'Projekte']],
    ['en', 'longer summary please', ['CV', 'Work experience', 'Projects']],
    [
      'de',
      'längere Zusammenfassung',
      ['Lebenslauf', 'Berufserfahrung', 'Projekte'],
    ],
  ] as const)('offers %s choices for %j', (locale, question, labels) => {
    expect(
      profileQuestionChoices(normalize(question), locale)?.map(
        ({ label }) => label,
      ),
    ).toEqual(labels);
  });

  it('links summary choices to the reviewed longer summaries', () => {
    expect(
      profileQuestionChoices('longer summary please', 'en')?.[0].ids,
    ).toEqual(expandedSummaries['longer summary of his cv']);
  });

  it('has no choices for open clarifications', () => {
    expect(profileQuestionChoices('weaknesses', 'en')).toBeUndefined();
    expect(profileQuestionChoices('cv', 'en')).toBeUndefined();
  });

  it.each([
    ['both', ['homelab-motivation', 'portfolio-leisure']],
    ['beides', ['homelab-motivation', 'portfolio-leisure']],
    ['Beide bitte', ['homelab-motivation', 'portfolio-leisure']],
    ['all of them', ['homelab-motivation', 'portfolio-leisure']],
    ['homelab', ['homelab-motivation']],
    ['the homelab one', ['homelab-motivation']],
    ['the first one', ['homelab-motivation']],
    ['das zweite', ['portfolio-leisure']],
    ['2', ['portfolio-leisure']],
    ['Projects', ['portfolio-leisure']],
  ])('resolves %j', (answer, expected) => {
    expect(resolveChoice(answer, MOTIVATION)).toEqual(expected);
  });

  it.each(['What is Hearthcoil?', 'neither', 'third', ''])(
    'leaves %j as a new question',
    (answer) => {
      expect(resolveChoice(answer, MOTIVATION)).toBeUndefined();
    },
  );

  it('removes duplicate facts when choices overlap', () => {
    expect(
      resolveChoice('both', [
        { id: 'a', label: 'A', names: ['A'], ids: ['cv-degree', 'cv-matura'] },
        { id: 'b', label: 'B', names: ['B'], ids: ['cv-matura', 'tutoring'] },
      ]),
    ).toEqual(['cv-degree', 'cv-matura', 'tutoring']);
  });
});

describe('fallback copy', () => {
  it('never asks the visitor to name a machine', () => {
    for (const locale of ['en', 'de'] as const)
      for (const index of [0, 1])
        expect(unknownReply(locale, index)).not.toMatch(/Rechner|machine/);
  });
});

function chatPanel(window: Window, mode: 'local' | 'index' = 'local') {
  vi.stubGlobal('document', window.document);
  window.document.documentElement.lang = 'en';
  window.document.body.innerHTML = `<section data-mode="${mode}" data-version="fixture"><div data-ask-result></div><div data-ask-actions></div><form><textarea></textarea><button type="submit">Ask</button></form><button type="button" data-ask-reset>New</button></section>`;
  const panel = window.document.querySelector('section')!;
  panel.dataset.messages = JSON.stringify({
    wait: 'Looking…',
    offline: 'Offline.',
  });
  setupAskWork(panel as unknown as HTMLElement);
  return panel;
}

async function submit(window: Window, panel: HTMLElement, question: string) {
  const button = panel.querySelector('button')!;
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
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  return panel.querySelectorAll('[data-ask-reply]')[replies]!;
}

const actionLabels = (panel: HTMLElement) =>
  Array.from(
    panel.querySelectorAll('[data-ask-actions] button'),
    (button) => button.textContent,
  );

const factText = (id: string) =>
  facts.find((fact) => fact.id === id)!.answer.en;

describe('choices in the chat', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(api: () => Response) {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path === '/ask-content-en.json')
        return Response.json({ locale: 'en', pages: [] });
      if (path === '/api/ask') return api();
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('answers “both” with every offered choice locally', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      const fetchMock = stubFetch(() => new Response(null, { status: 503 }));
      const panel = chatPanel(window) as unknown as HTMLElement;
      const question = await submit(window, panel, 'motivation');
      expect(question.textContent).toMatch(/self-hosting/);
      expect(actionLabels(panel)).toEqual(['Homelab', 'Projects']);

      const reply = await submit(window, panel, 'both');
      expect(reply.textContent).toContain(factText('homelab-motivation'));
      expect(reply.textContent).toContain(factText('portfolio-leisure'));
      expect(
        fetchMock.mock.calls.filter(([path]) => path === '/api/ask'),
      ).toHaveLength(0);
      expect(actionLabels(panel)).not.toContain('Homelab');
    } finally {
      await window.happyDOM.close();
    }
  });

  it('answers a single picked choice', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch(() => new Response(null, { status: 503 }));
      const panel = chatPanel(window) as unknown as HTMLElement;
      await submit(window, panel, 'motivation');
      const reply = await submit(window, panel, 'Homelab');
      expect(reply.textContent).toContain(factText('homelab-motivation'));
      expect(reply.textContent).not.toContain(factText('portfolio-leisure'));
    } finally {
      await window.happyDOM.close();
    }
  });

  it('suggests topics when the lookup fails', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch(() => new Response(null, { status: 503 }));
      const panel = chatPanel(window) as unknown as HTMLElement;
      const reply = await submit(window, panel, 'Is he left-handed?');
      expect(reply.textContent).toBe('Offline.');
      // Retry comes first, the topics follow it.
      expect(
        panel.querySelector('[data-ask-actions] [data-ask-retry]'),
      ).not.toBeNull();
      expect(actionLabels(panel).slice(1)).toEqual([...TOPIC_PROMPTS.en]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it('suggests topics after an unknown answer', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubFetch(() =>
        Response.json(documentAnswer([], 'unknown', 'local', 'en', 'fixture')),
      );
      const panel = chatPanel(window) as unknown as HTMLElement;
      const other = await submit(window, panel, 'Who won the World Cup?');
      await vi.waitFor(() => expect(other.textContent).not.toBe('Looking…'));
      expect(actionLabels(panel)).toEqual([...TOPIC_PROMPTS.en]);
      await submit(window, panel, 'cv');
      expect(actionLabels(panel)).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});

describe('choices across acknowledgements', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Gateway calls, answered with an unknown result. */
  function stubGateway() {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (/^\/ask-content-(?:en|de)\.json$/.test(path))
        return Response.json({
          locale: path.includes('-de') ? 'de' : 'en',
          pages: [],
        });
      if (path === '/api/ask')
        return Response.json(
          documentAnswer([], 'unknown', 'local', 'en', 'fixture'),
        );
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return () =>
      fetchMock.mock.calls.filter(([path]) => path === '/api/ask').length;
  }

  const choiceText = (question: string, locale: Locale, index: number) =>
    profileQuestionChoices(normalize(question), locale)![index].ids.map(
      (id) => facts.find((fact) => fact.id === id)!.answer[locale],
    );

  it.each([
    ['en', 'longer summary please', 'thanks', 'the second one', [1]],
    ['de', 'längere Zusammenfassung', 'danke', 'das zweite', [1]],
    ['en', 'motivation', 'thanks', 'both', [0, 1]],
    ['de', 'motivation', 'hallo', 'beide', [0, 1]],
  ] as const)(
    '%s: %j → %j keeps the choices for %j',
    async (locale, question, social, pick, picked) => {
      const window = new Window({ url: 'http://127.0.0.1:4511/' });
      try {
        const gatewayCalls = stubGateway();
        const panel = chatPanel(window) as unknown as HTMLElement;
        await submit(window, panel, question);
        const offered = actionLabels(panel);
        expect(offered.length).toBeGreaterThan(1);
        const calls = gatewayCalls();

        await submit(window, panel, social);
        expect(actionLabels(panel)).toEqual(offered);

        const reply = await submit(window, panel, pick);
        for (const index of picked)
          for (const text of choiceText(question, locale, index))
            expect(reply.textContent).toContain(text);
        expect(gatewayCalls()).toBe(calls);
        expect(actionLabels(panel)).not.toContain(offered[0]);
      } finally {
        await window.happyDOM.close();
      }
    },
  );

  it('drops the choices for a new question', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubGateway();
      const panel = chatPanel(window) as unknown as HTMLElement;
      await submit(window, panel, 'motivation');
      const other = await submit(window, panel, 'Who won the World Cup?');
      await vi.waitFor(() => expect(other.textContent).not.toBe('Looking…'));
      expect(actionLabels(panel)).not.toContain('Homelab');
      const reply = await submit(window, panel, 'both');
      await vi.waitFor(() => expect(reply.textContent).not.toBe('Looking…'));
      expect(reply.textContent).not.toContain(factText('homelab-motivation'));
    } finally {
      await window.happyDOM.close();
    }
  });

  it('keeps the choices when an acknowledgement is answered locally', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubGateway();
      const panel = chatPanel(window) as unknown as HTMLElement;
      await submit(window, panel, 'motivation');
      // "okay" is acknowledged locally and leaves the choices open (AC-3).
      await submit(window, panel, 'okay');
      expect(actionLabels(panel)).toContain('Homelab');
    } finally {
      await window.happyDOM.close();
    }
  });

  it('drops the choices for a social question that replaces them', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubGateway();
      const panel = chatPanel(window) as unknown as HTMLElement;
      await submit(window, panel, 'motivation');
      await submit(window, panel, 'What can you do?');
      expect(actionLabels(panel)).toEqual([]);
      const reply = await submit(window, panel, 'both');
      await vi.waitFor(() => expect(reply.textContent).not.toBe('Looking…'));
      expect(reply.textContent).not.toContain(factText('homelab-motivation'));
    } finally {
      await window.happyDOM.close();
    }
  });

  it('drops the choices on reset', async () => {
    const window = new Window({ url: 'http://127.0.0.1:4511/' });
    try {
      stubGateway();
      const panel = chatPanel(window) as unknown as HTMLElement;
      await submit(window, panel, 'motivation');
      panel.querySelector<HTMLButtonElement>('[data-ask-reset]')!.click();
      expect(actionLabels(panel)).toEqual([]);
      const reply = await submit(window, panel, 'both');
      await vi.waitFor(() => expect(reply.textContent).not.toBe('Looking…'));
      expect(reply.textContent).not.toContain(factText('homelab-motivation'));
    } finally {
      await window.happyDOM.close();
    }
  });
});
