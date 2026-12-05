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

/** One technology the facts record, one they never mention, in every joining form. */
const partial = [
  ['en', 'Has Timo worked with Python & Rust?'],
  ['en', 'Has Timo worked with Rust & Python?'],
  ['en', 'Has Timo worked with Python + Rust?'],
  ['en', 'Has Timo worked with Python+Rust?'],
  ['en', 'Has Timo worked with Python/Rust?'],
  ['en', 'Has Timo worked with Rust/Python?'],
  ['en', 'Has Timo worked with Python, Rust?'],
  ['en', 'Has Timo worked with Python, and Rust?'],
  ['en', 'Has Timo worked with Python alongside Rust?'],
  ['en', 'Has Timo worked with Rust alongside Python?'],
  ['en', 'Has Timo worked with Python together with Rust?'],
  ['en', 'Has Timo worked with Python along with Rust?'],
  ['en', 'Has Timo worked with Python and Ruby on Rails?'],
  ['en', 'Has Timo worked with Python and Spring Boot?'],
  ['en', 'Is Timo familiar with Python and Rust?'],
  ['en', 'Is Timo familiar with Rust and Python?'],
  ['en', 'Is Timo proficient in Python & Rust?'],
  ['de', 'Hat Timo mit Python & Rust gearbeitet?'],
  ['de', 'Hat Timo mit Rust & Python gearbeitet?'],
  ['de', 'Hat Timo Erfahrung mit Python + Rust?'],
  ['de', 'Hat Timo Erfahrung mit Python/Rust?'],
  ['de', 'Hat Timo Erfahrung mit Python, Rust?'],
  ['de', 'Hat Timo mit Python neben Rust gearbeitet?'],
  ['de', 'Hat Timo mit Rust neben Python gearbeitet?'],
  ['de', 'Hat Timo Erfahrung mit Python zusammen mit Rust?'],
  ['de', 'Hat Timo Erfahrung mit Python und Spring Boot?'],
  ['de', 'Ist Timo vertraut mit Python und Rust?'],
  ['de', 'Ist Timo vertraut mit Rust und Python?'],
  ['de', 'Kennt sich Timo mit Python und Rust aus?'],
  ['de', 'Kennt sich Timo mit Rust und Python aus?'],
] as const;

/** Only technologies the Python fact records, however they are joined. */
const answered = [
  ['en', 'Has Timo worked with Python?'],
  ['en', 'Is Timo familiar with Python?'],
  ['en', 'Has Timo worked with Python & Flask?'],
  ['en', 'Has Timo worked with Flask & Python?'],
  ['en', 'Has Timo worked with Python + Flask?'],
  ['en', 'Has Timo worked with Python/Flask?'],
  ['en', 'Has Timo worked with Python, Flask and SQLite?'],
  ['en', 'Has Timo worked with Python alongside Flask?'],
  ['en', 'Has Timo worked with Python together with SQLite?'],
  ['en', 'Is Timo familiar with Python and Flask?'],
  ['de', 'Ist Timo vertraut mit Python?'],
  ['de', 'Kennt sich Timo mit Python aus?'],
  ['de', 'Hat Timo mit Python & Flask gearbeitet?'],
  ['de', 'Hat Timo Erfahrung mit Python/Flask?'],
  ['de', 'Hat Timo mit Python neben Flask gearbeitet?'],
  ['de', 'Ist Timo vertraut mit Python und Flask?'],
  ['de', 'Kennt sich Timo mit Flask und Python aus?'],
] as const;

describe('joined technologies through the gateway', () => {
  it.each(partial)(
    '%s: "%s" is partial and keeps the Python fact',
    async (locale, question) => {
      const { status, body } = await ask1(locale, question);
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id }) => id)).toContain(PYTHON_FACT);
    },
  );

  it.each(answered)(
    '%s: "%s" with only recorded technologies stays answered',
    async (locale, question) => {
      const { body } = await ask1(locale, question);
      expect(body.status).toBe('answer');
      expect(body.claims.map(({ id }) => id)).toContain(PYTHON_FACT);
    },
  );
});
