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

const pick =
  (id: string) => async (_q: string, _l: string, candidates: typeof facts) => {
    const slot = candidates.findIndex((fact) => fact.id === id);
    return slot < 0
      ? { status: 'unknown', slots: [] }
      : { status: 'answer', slots: [slot + 1] };
  };

const ask1 = async (id: string, locale: string, question: string) => {
  await close();
  await open({ select: pick(id) });
  return ask({ locale, question, history: [] });
};

/** The fact that records C# and SQL, and no C or C++. */
const STADLER = 'stadler-plugins';
/** The fact that records Java and Vaadin, not Swing. */
const JAVA = 'abacus-workflow';
/** The fact that records Python and plain Flask. */
const PYTHON = 'spotify-python';

describe('technology identity through the gateway', () => {
  it.each([
    [STADLER, 'en', 'Has Timo worked with C++ at Stadler?'],
    [STADLER, 'de', 'Hat Timo bei Stadler mit C++ gearbeitet?'],
    [STADLER, 'en', 'Has Timo worked with C at Stadler?'],
    [STADLER, 'de', 'Hat Timo bei Stadler mit C gearbeitet?'],
    [PYTHON, 'en', 'Has Timo worked with Flask-RESTX?'],
    [PYTHON, 'de', 'Hat Timo Erfahrung mit Flask-Login?'],
    [PYTHON, 'en', 'Has Timo worked with Flask-Login?'],
    [PYTHON, 'de', 'Hat Timo mit Flask-RESTX gearbeitet?'],
    [JAVA, 'en', 'Has Timo worked with Java Swing?'],
    [JAVA, 'de', 'Hat Timo Erfahrung mit Java Swing?'],
    [PYTHON, 'en', 'Has Timo worked with Python and Flask-RESTX?'],
  ] as const)(
    '%s %s: "%s" is partial and keeps the parent fact',
    async (id, locale, question) => {
      const { status, body } = await ask1(id, locale, question);
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id: claim }) => claim)).toContain(id);
    },
  );

  it.each([
    [STADLER, 'en', 'Has Timo worked with C# at Stadler?'],
    [STADLER, 'de', 'Hat Timo bei Stadler mit C# gearbeitet?'],
    [STADLER, 'en', 'Has Timo worked with C# and SQL at Stadler?'],
    [JAVA, 'en', 'Has Timo worked with Java?'],
    [PYTHON, 'en', 'Has Timo worked with Flask?'],
    [PYTHON, 'de', 'Hat Timo Erfahrung mit Flask?'],
    [PYTHON, 'en', 'Has Timo worked with Python and Flask?'],
  ] as const)('%s %s: "%s" stays answered', async (id, locale, question) => {
    const { status, body } = await ask1(id, locale, question);
    expect(status).toBe(200);
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id: claim }) => claim)).toContain(id);
  });
});
