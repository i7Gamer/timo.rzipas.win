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

/** SpotifyTracker's Last.fm genres; no Discogs, no Spotify Connect there. */
const ENRICHMENT = 'spotify-enrichment';
/** MySpeed's frontend; no speed-test role for React. */
const STACK = 'myspeed-stack';
/** MySpeed's iperf3 test target. */
const TARGETS = 'myspeed-targets';

describe('provider role binding through the gateway', () => {
  it.each([
    [
      ENRICHMENT,
      'en',
      'Which service provides SpotifyTracker genres, Discogs?',
    ],
    [ENRICHMENT, 'en', 'Is Discogs the genre provider for SpotifyTracker?'],
    [
      ENRICHMENT,
      'en',
      'Does Spotify Connect provide the genres in SpotifyTracker?',
    ],
    [ENRICHMENT, 'de', 'Ist Discogs der Genre-Anbieter von SpotifyTracker?'],
    [
      ENRICHMENT,
      'de',
      'Liefert Spotify Connect die Genres von SpotifyTracker?',
    ],
    [STACK, 'en', 'Is React the speed test provider of MySpeed?'],
    [STACK, 'de', 'Ist React der Speedtest-Anbieter von MySpeed?'],
    [STACK, 'de', 'Liefert React die Speedtests von MySpeed?'],
    [STACK, 'en', 'Does Vue provide the frontend of MySpeed?'],
    [ENRICHMENT, 'en', 'Does SpotifyTracker get its genres from Discogs?'],
    [ENRICHMENT, 'en', 'Do the genres in SpotifyTracker come from Discogs?'],
    [ENRICHMENT, 'de', 'Bezieht SpotifyTracker seine Genres von Discogs?'],
    [ENRICHMENT, 'de', 'Kommen die Genres von SpotifyTracker aus Discogs?'],
    [ENRICHMENT, 'en', 'Does SpotifyTracker get its genres from discogs?'],
    [
      ENRICHMENT,
      'en',
      'Does SpotifyTracker get its genres from last.fm and discogs?',
    ],
    [
      ENRICHMENT,
      'en',
      'Does SpotifyTracker get its genres from discogs and last.fm?',
    ],
    [
      ENRICHMENT,
      'en',
      'Does SpotifyTracker get its genres from Last.fm and Discogs?',
    ],
    [
      ENRICHMENT,
      'en',
      'Does SpotifyTracker get its genres from Discogs and Last.fm?',
    ],
    [
      ENRICHMENT,
      'en',
      'Does SpotifyTracker get its genres from last.fm or discogs?',
    ],
    [ENRICHMENT, 'en', 'Does SpotifyTracker get its genres through discogs?'],
    [
      ENRICHMENT,
      'en',
      'Does SpotifyTracker get its genres via last.fm and discogs?',
    ],
    [
      ENRICHMENT,
      'de',
      'Bezieht SpotifyTracker seine Genres von last.fm und discogs?',
    ],
    [
      ENRICHMENT,
      'de',
      'Bezieht SpotifyTracker seine Genres von discogs und last.fm?',
    ],
    [
      ENRICHMENT,
      'de',
      'Bezieht SpotifyTracker seine Genres von Last.fm und Discogs?',
    ],
    [ENRICHMENT, 'de', 'Bezieht SpotifyTracker seine Genres über discogs?'],
    [
      ENRICHMENT,
      'de',
      'Bezieht SpotifyTracker seine Genres über last.fm oder discogs?',
    ],
    [
      ENRICHMENT,
      'de',
      'Kommen die Genres von SpotifyTracker aus last.fm und discogs?',
    ],
    [STACK, 'en', 'Does React provide the speed test and Express the backend?'],
    [
      STACK,
      'de',
      'Liefert React das Frontend und Vue das Backend von MySpeed?',
    ],
    [
      ENRICHMENT,
      'en',
      'Does Last.fm actually provide Discogs genres for SpotifyTracker?',
    ],
    [ENRICHMENT, 'en', 'Is Spotify the genre provider for SpotifyTracker?'],
    [ENRICHMENT, 'de', 'Ist Spotify der Genre-Anbieter von SpotifyTracker?'],
    [ENRICHMENT, 'en', 'Is discogs the genre provider for SpotifyTracker?'],
    [ENRICHMENT, 'de', 'Liefert discogs die Genres von SpotifyTracker?'],
    [
      ENRICHMENT,
      'en',
      'Does spotify connect provide the genres in SpotifyTracker?',
    ],
    [
      STACK,
      'en',
      'Does React provide both the frontend and the backend of MySpeed?',
    ],
    [
      STACK,
      'de',
      'Liefert React sowohl das Frontend als auch das Backend von MySpeed?',
    ],
    [STACK, 'en', 'does react provide the speed test of MySpeed?'],
  ] as const)(
    '%s %s: "%s" is partial and keeps the fact as context',
    async (id, locale, question) => {
      const { status, body } = await ask1(id, locale, question);
      expect(status).toBe(200);
      expect(body.status).toBe('partial');
      expect(body.claims.map(({ id: claim }) => claim)).toContain(id);
    },
  );

  it.each([
    [ENRICHMENT, 'en', 'Is Last.fm the genre provider for SpotifyTracker?'],
    [ENRICHMENT, 'de', 'Ist Last.fm der Genre-Anbieter von SpotifyTracker?'],
    [ENRICHMENT, 'en', 'Which service provides SpotifyTracker genres?'],
    [TARGETS, 'en', 'Is iperf3 a speed test provider in MySpeed?'],
    [TARGETS, 'de', 'Ist iperf3 ein Speedtest-Anbieter in MySpeed?'],
    [STACK, 'en', 'Does React provide the frontend of MySpeed?'],
    [ENRICHMENT, 'en', 'is last.fm the genre provider for spotifytracker?'],
    [STACK, 'en', 'Does Express provide the backend of MySpeed?'],
    [ENRICHMENT, 'en', 'Does SpotifyTracker get its genres from Last.fm?'],
    [ENRICHMENT, 'en', 'Do the genres in SpotifyTracker come from Last.fm?'],
    [ENRICHMENT, 'de', 'Bezieht SpotifyTracker seine Genres von Last.fm?'],
    [ENRICHMENT, 'de', 'Kommen die Genres von SpotifyTracker aus Last.fm?'],
    [ENRICHMENT, 'en', 'Does Last.fm actually provide SpotifyTracker genres?'],
    [
      ENRICHMENT,
      'de',
      'Liefert Last.fm tatsächlich die Genres von SpotifyTracker?',
    ],
    [
      STACK,
      'en',
      'Does React provide the frontend and Express the backend of MySpeed?',
    ],
    [
      STACK,
      'de',
      'Liefert React das Frontend und Express das Backend von MySpeed?',
    ],
    [STACK, 'en', 'Does React really provide the frontend of MySpeed?'],
    [STACK, 'de', 'Liefert React das Frontend von MySpeed?'],
  ] as const)('%s %s: "%s" stays answered', async (id, locale, question) => {
    const { status, body } = await ask1(id, locale, question);
    expect(status).toBe(200);
    expect(body.status).toBe('answer');
    expect(body.claims.map(({ id: claim }) => claim)).toContain(id);
  });
});
