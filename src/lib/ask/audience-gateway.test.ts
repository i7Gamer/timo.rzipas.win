import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGateway } from '../../../services/ask/server';
import { facts } from './catalog';
import { corpusVersion } from './version';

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

/** Selects the Tutto multiplayer fact whenever it is offered. */
const pickModes = async (_q: string, _l: string, candidates: typeof facts) => {
  const slot = candidates.findIndex((fact) => fact.id === 'tutto-modes');
  return slot < 0
    ? { status: 'unknown', slots: [] }
    : { status: 'answer', slots: [slot + 1] };
};

const ask1 = async (locale: string, question: string) => {
  await close();
  await open({ select: pickModes });
  return ask({ locale, question, history: [] });
};

/** Audience wording the multiplayer fact says nothing about, EN and DE. */
const audience = [
  ['en', 'Can teachers use the Tutto multiplayer modes?'],
  ['en', 'Can Tutto multiplayer modes be used in the classroom?'],
  ['en', 'Can pupils play the Tutto multiplayer modes in class?'],
  ['de', 'Können Lehrer die Mehrspielermodi von Tutto im Unterricht nutzen?'],
  ['de', 'Hat Tutto Mehrspielermodi für den Unterricht?'],
  ['de', 'Können Schüler die Tutto-Mehrspielermodi nutzen?'],
  ['en', 'Could my kids play Tutto together online?'],
  ['en', 'Is online Tutto suitable for the whole family?'],
  ['de', 'Können Kinder bei Tutto online gegeneinander spielen?'],
  ['de', 'Ist Tutto online für Familien geeignet?'],
] as const;

describe('audience wording through the gateway', () => {
  it.each(audience)(
    '%s: "%s" is partial and keeps the modes',
    async (locale, question) => {
      const { status, body } = await ask1(locale, question);
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
    },
  );

  it.each([
    ['en', 'Does Tutto have multiplayer modes?'],
    ['de', 'Hat Tutto Mehrspielermodi?'],
  ] as const)('%s: plain "%s" stays answered', async (locale, question) => {
    const { body } = await ask1(locale, question);
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
  });

  it('keeps the supported clause of a mixed question and states the gap', async () => {
    const { body } = await ask1(
      'en',
      'Does Tutto have multiplayer modes, and can teachers use them in class?',
    );
    expect(body.status).toBe('partial');
    expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
  });

  it('does the same in German for a mixed question', async () => {
    const { body } = await ask1(
      'de',
      'Hat Tutto Mehrspielermodi, und können Lehrer sie im Unterricht nutzen?',
    );
    expect(body.status).toBe('partial');
    expect(body.claims.map(({ id }) => id)).toContain('tutto-modes');
  });
});

/** Rust is a skill no fact records: ranked Stadler evidence must not stand in for it. */
const rust = [
  ['en', 'Does Timo have experience with Rust?'],
  ['en', 'What is your technical background with Rust?'],
  ['en', 'Did Timo write Rust at Stadler?'],
  ['de', 'Hatte Timo schon Erfahrung mit Rust?'],
  ['de', 'Hat Timo bei Stadler mit Rust gearbeitet?'],
] as const;

describe('a skill qualifier through the ranking path', () => {
  it.each(rust)(
    '%s: "%s" never answers from generic Stadler evidence',
    async (locale, question) => {
      const ids = ['stadler-vpn', 'early-stadler'];
      const rank = vi.fn(async () => ({ corpusVersion, ids }));
      const select = vi.fn(
        async (_q: string, _l: string, candidates: typeof facts) => ({
          status: 'answer',
          slots: candidates
            .map((fact, index) => (ids.includes(fact.id) ? index + 1 : 0))
            .filter(Boolean),
        }),
      );
      await close();
      await open({ rank, select });
      const { body } = await ask({ locale, question, history: [] });
      expect(body.status).not.toBe('answer');
    },
  );
});
