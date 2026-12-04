// Age suitability and a requested quantity are claims of their own: the
// general multiplayer fact (local and online rooms) states neither an age
// range nor a player count, so it may answer only the multiplayer part.
import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { extractPage } from '../../../scripts/ask-content';
import { askModel } from '../../../services/ask/selection';
import { createGateway } from '../../../services/ask/server';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { coversRequest } from './evidence-rule';
import { namesUnrecordedAge, namesUnstatedAmount } from './requested-attribute';
import { findSiteContent, parseSiteContent } from './site-content';

const MODES = ['tutto-modes'];
const ORIGIN = 'http://127.0.0.1:4511';
const byId = (ids: readonly string[]) =>
  ids.map((id) => facts.find((fact) => fact.id === id)!);

/** Ages worded in ways no list of audience nouns would contain. */
const ages = [
  ['Can preschoolers play Tutto together online?', 'en'],
  ['Could a 7-year-old play Tutto together online?', 'en'],
  ['Could a seven-year-old play Tutto together online?', 'en'],
  ['Could a seven year old play Tutto together online?', 'en'],
  ['Can someone aged 7 play Tutto online?', 'en'],
  ['Can my 12 year old niece play Tutto online?', 'en'],
  ['Is Tutto online fine for toddlers?', 'en'],
  ['What age can play the Tutto online modes?', 'en'],
  ['Kann mein siebenjähriger Neffe Tutto online spielen?', 'de'],
  ['Kann meine siebenjährige Nichte Tutto online spielen?', 'de'],
  ['Kann ein 7-jähriges Kind Tutto online spielen?', 'de'],
  ['Kann ein Siebenjähriger Tutto online spielen?', 'de'],
  ['Kann mein Sohn mit 8 Jahren Tutto online spielen?', 'de'],
  ['Ab wie vielen Jahren kann man Tutto online spielen?', 'de'],
  ['Ab 7 Jahren Tutto online spielen?', 'de'],
  ['Können Kleinkinder Tutto online spielen?', 'de'],
  ['Können Vorschulkinder Tutto online zusammen spielen?', 'de'],
  ['Ab welchem Alter kann man Tutto online spielen?', 'de'],
] as const;

/** Multiplayer questions that name no age or audience. */
const plain = [
  ['Can people play Tutto together online?', 'en'],
  ['Does Tutto have multiplayer modes?', 'en'],
  ['Can friends play Tutto online together?', 'en'],
  ['Hat Tutto Mehrspielermodi?', 'de'],
  ['Können Freunde bei Tutto online gegeneinander spielen?', 'de'],
] as const;

const run = (question: string, locale: Locale) =>
  askModel(
    async () => ({ status: 'answer', slots: [1] }),
    question,
    locale,
    byId(MODES),
    new AbortController().signal,
  );

describe('namesUnrecordedAge', () => {
  it.each(ages)('finds the age in "%s"', (question) => {
    expect(namesUnrecordedAge(normalize(question), [])).toBe(true);
  });

  it.each(plain)('finds no age in "%s"', (question) => {
    expect(namesUnrecordedAge(normalize(question), [])).toBe(false);
  });

  it('accepts an age the facts record', () => {
    expect(
      namesUnrecordedAge(normalize('Is it for ages 7 and up?'), [
        'recommended',
        'ages',
      ]),
    ).toBe(false);
    expect(namesUnrecordedAge(normalize('Ab welchem Alter?'), ['alter'])).toBe(
      false,
    );
  });

  it.each([
    'How old is the Spotify rewrite?',
    'Did Timo work at Stadler for 7 years?',
    'Does Tutto support 4 players?',
    'Hat Timo 7 Projekte gebaut?',
    'Does a coding agent count as a passed test in the supervisor?',
    'Can agents run the Hearthcoil tests?',
    'Does the agency in the project use Python?',
    'Is there an agenda for the Hearthcoil supervisor?',
    'Is there an alternative to Tutto online rooms?',
    'Wenn ein Coding-Agent fertig meldet, zählt das als Test?',
    'Gibt es eine Alternative zu den Tutto Online Modi?',
  ])('does not mistake "%s" for an age', (question) => {
    expect(namesUnrecordedAge(normalize(question), [])).toBe(false);
  });
});

describe('age suitability is an independent claim', () => {
  it.each(ages)('%s is not covered by the modes fact', (question) => {
    expect(coversRequest(question, MODES)).toBe(false);
  });

  it.each(ages)(
    'keeps the multiplayer part of "%s" as partial',
    async (question, locale) => {
      const result = await run(question, locale);
      expect(result).toMatchObject({ status: 'partial' });
      expect(result?.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each(plain)('%s stays answered', async (question, locale) => {
    expect(coversRequest(question, MODES)).toBe(true);
    expect(await run(question, locale)).toMatchObject({ status: 'answer' });
  });
});

describe('a quantity the evidence does not state', () => {
  it.each([
    'How many people can play Tutto?',
    'How many players can join a Tutto room?',
    'Wie viele Leute können Tutto spielen?',
    'Wie viele Spieler passen in einen Tutto-Raum?',
  ])('%s is not covered by the modes fact', (question) => {
    expect(coversRequest(question, MODES)).toBe(false);
  });

  it.each([
    [
      'spotify-reconciliation-example',
      'In the SpotifyTracker regression test, how many real repeat listens must survive when the API resends the history?',
    ],
    [
      'spotify-reconciliation-example',
      'Wie viele echte Wiederholungen müssen im SpotifyTracker-Regressionstest erhalten bleiben, wenn die API den Verlauf erneut sendet?',
    ],
    [
      'hearthcoil-contribution',
      'From how many angles did he film those movements?',
    ],
    [
      'hearthcoil-contribution',
      'Aus wie vielen Blickwinkeln hat er diese Bewegungen gefilmt?',
    ],
  ])('stays covered when %s spells the number out: %s', (id, question) => {
    expect(coversRequest(question, [id])).toBe(true);
  });

  it('still needs a number when the fact names none', () => {
    expect(
      namesUnstatedAmount(normalize('How many people can play Tutto?'), MODES),
    ).toBe(true);
    expect(
      namesUnstatedAmount(
        normalize('Wie viele Leute können Tutto spielen?'),
        MODES,
      ),
    ).toBe(true);
  });

  it('does not take an article for a count', () => {
    expect(
      namesUnstatedAmount(normalize('How many rooms are there?'), MODES),
    ).toBe(true);
  });

  it('stays covered when a fact states a number', () => {
    expect(
      coversRequest('How many years has Timo worked at Stadler?', [
        'early-stadler',
      ]),
    ).toBe(true);
  });
});

let gateway: Server | undefined;
let port = 0;

async function open(options: Parameters<typeof createGateway>[0]) {
  gateway = createGateway(options);
  await new Promise<void>((resolve) =>
    gateway!.listen(0, '127.0.0.1', resolve),
  );
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  port = address.port;
}

function ask(body: object) {
  return new Promise<{
    status: number;
    body: { claims: { id: string }[]; status?: string };
  }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/ask',
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4511',
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          'X-Forwarded-For': '127.0.0.1',
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk) => (text += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }),
        );
      },
    ).on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

afterEach(async () => {
  if (gateway)
    await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  gateway = undefined;
});

/** Selects the Tutto multiplayer fact whenever it is offered. */
const pickModes = async (_q: string, _l: string, candidates: typeof facts) => {
  const slot = candidates.findIndex((fact) => fact.id === 'tutto-modes');
  return slot < 0
    ? { status: 'unknown', slots: [] }
    : { status: 'answer', slots: [slot + 1] };
};

const TUTTO_TURN = {
  en: {
    question: 'Does Tutto have multiplayer modes?',
    answer: facts.find(({ id }) => id === 'tutto-modes')!.answer.en,
    claimIds: ['tutto-modes'],
  },
  de: {
    question: 'Hat Tutto Mehrspielermodi?',
    answer: facts.find(({ id }) => id === 'tutto-modes')!.answer.de,
    claimIds: ['tutto-modes'],
  },
} as const;

describe('through the gateway', () => {
  it.each(ages)(
    '%s is partial with the modes kept',
    async (question, locale) => {
      await open({ select: pickModes });
      const { status, body } = await ask({ locale, question, history: [] });
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each(plain)('%s stays answered', async (question, locale) => {
    await open({ select: pickModes });
    const { body } = await ask({ locale, question, history: [] });
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
  });

  it.each([
    ['en', 'How many people can play it?'],
    ['en', 'Could a 7-year-old play it?'],
    ['de', 'Wie viele Leute können es spielen?'],
    ['de', 'Kann ein Siebenjähriger es spielen?'],
  ] as const)(
    '%s: "%s" after a Tutto turn keeps the fact as partial',
    async (locale, question) => {
      await open({ select: pickModes });
      const { body } = await ask({
        locale,
        question,
        history: [TUTTO_TURN[locale]],
      });
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each([
    ['en', 'How many people can play it?'],
    ['de', 'Wie viele Leute können es spielen?'],
  ] as const)(
    '%s: orphan "%s" without a subject abstains',
    async (locale, question) => {
      await open({ select: pickModes });
      const { body } = await ask({ locale, question, history: [] });
      expect(body.status).not.toBe('answer');
      expect(body.claims.map(({ id }) => id)).not.toContain('tutto-modes');
    },
  );
});

describe('a quantity the facts document stays answered', () => {
  it('answers a stated number', async () => {
    const withNumber = facts.find(
      ({ id, answer }) => id === 'early-stadler' && /\d/.test(answer.en),
    );
    expect(withNumber).toBeDefined();
    expect(
      coversRequest('How many people did Timo work with at Stadler?', [
        withNumber!.id,
      ]),
    ).toBe(true);
  });
});

/** The browser's page index: a Tutto page that states neither an age nor a count. */
const PAGE: Record<Locale, string> = {
  en: '<main><h1>Tutto</h1><p>Timo built Tutto for local play and synchronised online rooms, with physical or digital dice.</p></main>',
  de: '<main><h1>Tutto</h1><p>Timo entwickelte Tutto für lokales Spiel und synchronisierte Online-Spielräume, mit echten oder digitalen Würfeln.</p></main>',
};
const index = (locale: Locale) =>
  parseSiteContent(
    { locale, pages: [extractPage(PAGE[locale], '/projects/tutto/')] },
    locale,
  )!;

describe('browser index mode', () => {
  it.each(ages)(
    '%s never answers from the multiplayer page alone',
    (question, locale) => {
      const result = findSiteContent(question, index(locale));
      expect(result?.status).not.toBe('answer');
    },
  );

  it.each([
    ['How many people can play Tutto?', 'en'],
    ['Wie viele Leute können Tutto spielen?', 'de'],
  ] as const)('%s never answers without a number', (question, locale) => {
    const result = findSiteContent(question, index(locale));
    expect(result?.status).not.toBe('answer');
  });

  it.each([
    ['Does Tutto have online rooms?', 'en'],
    ['Hat Tutto Online-Spielräume?', 'de'],
  ] as const)('%s stays answered', (question, locale) => {
    expect(findSiteContent(question, index(locale))?.status).toBe('answer');
  });
});
