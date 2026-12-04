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

describe('technology as a direct object through the gateway', () => {
  it.each([
    [PYTHON, 'en', 'Has Timo used Flask-Login?'],
    [PYTHON, 'en', 'Did Timo use Django for SpotifyTracker?'],
    [PYTHON, 'en', 'Is Timo using Django for SpotifyTracker?'],
    [PYTHON, 'en', 'Did Timo write Django apps for SpotifyTracker?'],
    [PYTHON, 'en', 'Has Timo used Flask and Django?'],
    [PYTHON, 'en', 'Did Timo use Go for SpotifyTracker?'],
    [PYTHON, 'en', 'Does Timo know Swift from SpotifyTracker?'],
    [PYTHON, 'de', 'Hat Timo Flask-Login benutzt?'],
    [PYTHON, 'de', 'Hat Timo für SpotifyTracker Django verwendet?'],
    [
      PYTHON,
      'de',
      'Hat Timo Django-Anwendungen für SpotifyTracker geschrieben?',
    ],
    [STADLER, 'en', 'Did Timo write C++ plug-ins at Stadler?'],
    [STADLER, 'en', 'Did Timo code in C++ at Stadler?'],
    [STADLER, 'en', 'Did Timo program C plug-ins at Stadler?'],
    [STADLER, 'en', 'Did Timo write F# plug-ins at Stadler?'],
    [STADLER, 'de', 'Hat Timo bei Stadler C++-Plug-ins geschrieben?'],
    [STADLER, 'de', 'Hat Timo bei Stadler C-Plug-ins programmiert?'],
    [PYTHON, 'en', 'Was Rust used for SpotifyTracker?'],
    [PYTHON, 'en', 'Was SpotifyTracker written in Go?'],
    [PYTHON, 'en', 'Is SpotifyTracker Rust-based?'],
    [PYTHON, 'de', 'Hat Timo für SpotifyTracker Rust verwendet?'],
    [PYTHON, 'de', 'Wurde Rust für SpotifyTracker eingesetzt?'],
    [PYTHON, 'de', 'Ist SpotifyTracker in Rust geschrieben?'],
    [PYTHON, 'de', 'Ist SpotifyTracker Rust-basiert?'],
    [PYTHON, 'en', "Is Rust part of SpotifyTracker's stack?"],
    [PYTHON, 'de', 'Gehört Rust zum Stack von SpotifyTracker?'],
    [PYTHON, 'en', 'Does SpotifyTracker use Flask-Security?'],
    [PYTHON, 'en', 'Does SpotifyTracker depend on Go?'],
    [PYTHON, 'de', 'Läuft SpotifyTracker auf Rust?'],
    [JAVA, 'en', 'Did Timo use Java Swing at Abacus?'],
    [JAVA, 'de', 'Hat Timo bei Abacus Java Swing benutzt?'],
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
    [PYTHON, 'en', "Is Flask part of SpotifyTracker's stack?"],
    [PYTHON, 'de', 'Gehört Flask zum Stack von SpotifyTracker?'],
    [PYTHON, 'en', 'Was Python used for SpotifyTracker?'],
    [PYTHON, 'de', 'Wurde Python für SpotifyTracker verwendet?'],
    [PYTHON, 'de', 'Ist SpotifyTracker in Python geschrieben?'],
    [PYTHON, 'en', 'Has Timo used Flask?'],
    [PYTHON, 'en', 'Did Timo use Python for SpotifyTracker?'],
    [PYTHON, 'en', 'Did Timo use Python and Flask for SpotifyTracker?'],
    [PYTHON, 'de', 'Hat Timo Flask benutzt?'],
    [PYTHON, 'de', 'Hat Timo für SpotifyTracker Python verwendet?'],
    [STADLER, 'en', 'Did Timo write C# plug-ins at Stadler?'],
    [STADLER, 'de', 'Hat Timo bei Stadler C#-Plug-ins geschrieben?'],
    [JAVA, 'en', 'Did Timo use Java at Abacus?'],
  ] as const)('%s %s: "%s" stays answered', async (id, locale, question) => {
    const { status, body } = await ask1(id, locale, question);
    expect(status).toBe(200);
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id: claim }) => claim)).toContain(id);
  });
});
