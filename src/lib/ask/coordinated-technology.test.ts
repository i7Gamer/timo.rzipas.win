import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../../../services/ask/server';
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

/** The one fact that records Python (and Flask, SQLite) and nothing about Rust. */
const PYTHON_FACT = 'spotify-python';

const pickPython = async (_q: string, _l: string, candidates: typeof facts) => {
  const slot = candidates.findIndex((fact) => fact.id === PYTHON_FACT);
  return slot < 0
    ? { status: 'unknown', slots: [] }
    : { status: 'answer', slots: [slot + 1] };
};

const ask1 = async (locale: string, question: string) => {
  await close();
  await open({ select: pickPython });
  return ask({ locale, question, history: [] });
};

/** One technology the facts record, one they never mention, in every coordination. */
const mixed = [
  ['en', 'Has Timo worked with Python and Rust?'],
  ['en', 'Has Timo worked with Rust and Python?'],
  ['en', 'Has Timo worked with Python as well as Rust?'],
  ['en', 'Has Timo worked with Python or Rust?'],
  ['en', 'Has Timo worked with Python, Rust and Go?'],
  ['en', 'Does Timo have experience with Rust and Python?'],
  ['en', 'Can Timo maintain systems built with Python and Rust?'],
  ['en', 'Can Timo maintain systems built with Rust and Python?'],
  ['de', 'Hat Timo mit Python und Rust gearbeitet?'],
  ['de', 'Hat Timo mit Rust und Python gearbeitet?'],
  ['de', 'Hat Timo mit Python sowie Rust gearbeitet?'],
  ['de', 'Hat Timo mit Python oder Rust gearbeitet?'],
  ['de', 'Hat Timo Erfahrung mit Python und Rust?'],
  ['de', 'Hat Timo Erfahrung mit Rust und Python?'],
  ['de', 'Kann Timo Systeme warten, die mit Python und Rust gebaut sind?'],
  ['de', 'Kann Timo Systeme betreuen, die mit Rust und Python gebaut sind?'],
] as const;

describe('coordinated technologies through the gateway', () => {
  it.each(mixed)(
    '%s: "%s" is partial and keeps the Python fact',
    async (locale, question) => {
      const { status, body } = await ask1(locale, question);
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain(PYTHON_FACT);
    },
  );

  it.each([
    ['en', 'Has Timo worked with Python?'],
    ['en', 'Has Timo worked with Python and Flask?'],
    ['en', 'Has Timo worked with Flask, Python and SQLite?'],
    ['en', 'Can Timo maintain systems built with Python and Flask?'],
    ['de', 'Hat Timo mit Python gearbeitet?'],
    ['de', 'Hat Timo mit Python und Flask gearbeitet?'],
    ['de', 'Hat Timo Erfahrung mit Flask sowie Python?'],
    ['de', 'Kann Timo Systeme warten, die mit Python und SQLite gebaut sind?'],
  ] as const)(
    '%s: "%s" with only recorded technologies stays answered',
    async (locale, question) => {
      const { body } = await ask1(locale, question);
      expect(body.status).toBe('answer');
      expect(body.claims.map(({ id }) => id)).toContain(PYTHON_FACT);
    },
  );
});
