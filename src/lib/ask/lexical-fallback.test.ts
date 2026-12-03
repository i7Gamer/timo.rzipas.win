import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectorCandidates } from '../../../services/ask/selection';
import { createGateway } from '../../../services/ask/server';
import { corpusVersion } from './version';
import { facts } from './catalog';
import { isTopicCandidate, topicCandidates } from './topics';

const ORIGIN = 'http://127.0.0.1:4511';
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
          resolve({
            status: response.statusCode ?? 0,
            body: JSON.parse(text),
          }),
        );
      },
    ).on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

/** Picks the first candidate, as a selector offered only topics would. */
const pickFirst = async (_q: string, _l: string, candidates: typeof facts) =>
  candidates.length
    ? { status: 'answer', slots: [1] }
    : { status: 'unknown', slots: [] };

async function close() {
  if (gateway)
    await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  gateway = undefined;
}

/** One question per gateway: the inference quota is shared by all clients. */
async function askOnce(
  options: Parameters<typeof createGateway>[0],
  input: { locale: string; question: string; history: unknown },
) {
  await close();
  await open(options);
  const { locale, question, history } = input;
  return ask({ locale, question, history: [history] });
}

afterEach(close);

const turn = (question: string, claimIds: string[]) => ({
  question,
  answer: claimIds
    .map((id) => facts.find((fact) => fact.id === id)!.answer.en)
    .join(' '),
  claimIds,
});

/** Follow-ups that only match broad topics, EN/DE, with an unseen paraphrase. */
const followUps = [
  {
    locale: 'de',
    question: 'Aus wie vielen Blickwinkeln hat er diese Bewegungen gefilmt?',
    history: turn('Wozu nahm Timo Angriffsbewegungen auf?', [
      'hearthcoil-contribution',
    ]),
  },
  {
    locale: 'de',
    question: 'Mit wie vielen Kameras wurden jene Bewegungen aufgezeichnet?',
    history: turn('Wozu nahm Timo Angriffsbewegungen auf?', [
      'hearthcoil-contribution',
    ]),
  },
  {
    locale: 'de',
    question: 'In welcher Version wurde sein Beitrag erwähnt?',
    history: turn('Wurde Timo für einen Beitrag erwähnt?', [
      'spotify-upstream-review',
    ]),
  },
  {
    locale: 'en',
    question: 'From how many angles did he film those movements?',
    history: turn('Why was Timo recording attack movements?', [
      'hearthcoil-contribution',
    ]),
  },
  {
    locale: 'en',
    question: 'How many cameras captured those motions?',
    history: turn('Why was Timo recording attack movements?', [
      'hearthcoil-contribution',
    ]),
  },
] as const;

describe('safe fallback without ranked facts', () => {
  it.each(followUps)(
    'offers no topic overview with no ranker: $question',
    async (input) => {
      const select = vi.fn(pickFirst);
      const { status, body } = await askOnce({ select }, input);
      expect(status).toBe(200);
      const offered = select.mock.calls.flatMap(([, , list]) => list);
      expect(offered.some(isTopicCandidate)).toBe(false);
      // A pool of the previous topic's facts may still be answered; nothing
      // else is, and never an overview of several unrelated sources.
      if (!offered.length)
        expect(body).toMatchObject({ status: 'unknown', claims: [] });
      expect(body.claims.length).toBeLessThanOrEqual(1);
    },
  );

  it.each([
    ['an empty ranking', async () => ({ corpusVersion, ids: [] })],
    [
      'a failing ranker',
      async () => {
        throw new Error('ranker down');
      },
    ],
  ])('abstains when the ranker gives %s', async (_name, rank) => {
    for (const input of followUps) {
      const { status, body } = await askOnce(
        { rank, select: vi.fn(pickFirst) },
        input,
      );
      expect(status).toBe(200);
      expect(body).toMatchObject({ status: 'unknown', claims: [] });
    }
  });

  it('still lets the selector choose among ranked facts', async () => {
    const ids = ['hearthcoil-contribution'];
    const rank = vi.fn(async () => ({ corpusVersion, ids }));
    const select = vi.fn(
      async (_q: string, _l: string, candidates: typeof facts) => ({
        status: 'answer',
        slots: [candidates.findIndex((fact) => ids.includes(fact.id)) + 1],
      }),
    );
    const { body } = await askOnce({ rank, select }, followUps[3]);
    expect(body.claims).toMatchObject([{ id: 'hearthcoil-contribution' }]);
  });
});

describe('selectorCandidates', () => {
  const ranked = facts.filter(({ id }) =>
    ['hearthcoil-contribution', 'hearthcoil-game', 'tutto-modes'].includes(id),
  );
  const topics = topicCandidates();
  const specific = facts.filter(({ id }) => id === 'cv-degree');

  it('returns the ranked facts when nothing else matched', () => {
    expect(selectorCandidates(ranked, [])).toEqual(ranked);
    expect(selectorCandidates(undefined, [])).toEqual([]);
  });

  it('leaves candidates with a specific fact unchanged', () => {
    expect(selectorCandidates(undefined, specific)).toEqual(specific);
    expect(selectorCandidates(ranked, specific)).toEqual(specific);
  });

  it('keeps topics only beside ranked facts', () => {
    expect(selectorCandidates(ranked, topics)).toEqual([
      ...ranked.slice(0, 2),
      ...topics,
    ]);
    expect(selectorCandidates([], topics)).toEqual([]);
    expect(selectorCandidates(undefined, topics)).toEqual([]);
  });
});
