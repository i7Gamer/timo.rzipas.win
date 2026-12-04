import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../../../services/ask/server';
import { corpusVersion } from './version';
import { facts } from './catalog';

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

async function close() {
  if (gateway)
    await new Promise<void>((resolve) => gateway!.close(() => resolve()));
  gateway = undefined;
}

afterEach(close);

const HISTORY = {
  de: {
    question:
      'Konnte man auf der Klassenwebsite an der HTL Dornbirn Dateien teilen?',
    claimIds: ['htl-dornbirn-class-website'],
  },
  en: {
    question: 'Did the class site at HTL Dornbirn support sharing files?',
    claimIds: ['htl-dornbirn-class-website'],
  },
} as const;

const QUESTION = {
  de: 'In welchem Schuljahr war er, als er sie gebaut hat?',
  en: 'Which year of school was he in when he built it?',
} as const;

/** Ranks the given facts and lets a controlled selector pick some of them. */
async function followUp(locale: 'de' | 'en', pool: string[], picks: string[]) {
  const rank = async () => ({ corpusVersion, ids: pool });
  const select = async (_q: string, _l: string, candidates: typeof facts) => {
    const slots = candidates
      .map((fact, index) => (picks.includes(fact.id) ? index + 1 : 0))
      .filter(Boolean);
    return slots.length
      ? { status: 'answer', slots }
      : { status: 'unknown', slots: [] };
  };
  await close();
  await open({ rank, select });
  const { question, claimIds } = HISTORY[locale];
  return ask({
    locale,
    question: QUESTION[locale],
    history: [
      {
        question,
        answer: facts.find((fact) => fact.id === claimIds[0])!.answer[locale],
        claimIds,
      },
    ],
  });
}

describe.each(['de', 'en'] as const)(
  'follow-up subject safety (%s)',
  (locale) => {
    it('never answers a back-reference from a fact about another subject', async () => {
      const { status, body } = await followUp(
        locale,
        ['career-role-titles', 'cv-2015-2016'],
        ['cv-2015-2016'],
      );
      expect(status).toBe(200);
      expect(body.status).not.toBe('answer');
      expect(body.claims.map(({ id }) => id)).not.toContain('cv-2015-2016');
    });

    it('answers from the resolved subject own fact', async () => {
      const { body } = await followUp(
        locale,
        ['htl-dornbirn-class-website'],
        ['htl-dornbirn-class-website'],
      );
      expect(body.status).toBe('answer');
      expect(body.claims.map(({ id }) => id)).toEqual([
        'htl-dornbirn-class-website',
      ]);
    });

    it('drops the off-subject fact when the selector also picks an off-subject one', async () => {
      const { status, body } = await followUp(
        locale,
        ['htl-dornbirn-class-website', 'cv-2015-2016'],
        ['htl-dornbirn-class-website', 'cv-2015-2016'],
      );
      expect(status).toBe(200);
      expect(body.claims.map(({ id }) => id)).not.toContain('cv-2015-2016');
    });
  },
);
