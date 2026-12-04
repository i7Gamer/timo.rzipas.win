import { request, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from '../../../services/ask/server';
import { prepareQuestion } from '../../../services/ask/selection';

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
    body: {
      claims: { id: string; text: string; sourceId: string }[];
      sources: { id: string; label: string; href: string }[];
      status?: string;
    };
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

const CLAIM = 'spotify-python';
const SOURCE = (locale: 'en' | 'de') => ({
  id: 'spotify-code',
  label: `SpotifyTracker · ${locale === 'en' ? 'What I built' : 'Mein Beitrag'}`,
  href: '/projects/spotify-stats-tracker/#contribution',
});

/** Backend-language wordings with the project before or after the backend. */
const backend = [
  ['en', 'What backend language does SpotifyTracker use?'],
  ['en', 'Which language is the SpotifyTracker backend written in?'],
  ['en', 'In which language is the SpotifyTracker backend written?'],
  ['en', 'Which language is the backend of SpotifyTracker built with?'],
  ['de', 'Welche Backend-Sprache verwendet SpotifyTracker?'],
  ['de', 'In welcher Sprache ist das Backend von SpotifyTracker geschrieben?'],
  ['de', 'Welche Sprache nutzt das Backend von SpotifyTracker?'],
] as const;

/** Platform, mobile and unrelated variants must not reach the stack fact. */
const unsupported = [
  ['en', 'Which language is the SpotifyTracker mobile app written in?'],
  ['en', 'What backend language does SpotifyTracker use on Windows?'],
  ['en', 'Which platform does SpotifyTracker run on?'],
  ['en', 'Which language is the SpotifyTracker backend written in on Android?'],
  ['en', 'Which language is the Carini backend written in?'],
  [
    'de',
    'In welcher Sprache ist die mobile App von SpotifyTracker geschrieben?',
  ],
  ['de', 'Auf welcher Plattform läuft SpotifyTracker?'],
  ['de', 'Welche Sprache nutzt das Backend von Hearthcoil?'],
] as const;

describe('SpotifyTracker backend wording', () => {
  it.each(backend)(
    'index mode answers %s "%s" with the exact citation',
    (locale, question) => {
      const { fallback } = prepareQuestion(question, locale);
      expect(fallback.claims.map(({ id }) => id)).toEqual([CLAIM]);
      expect(fallback.sources).toEqual([SOURCE(locale)]);
    },
  );

  it.each(backend)(
    'gateway answers %s "%s" with the exact citation',
    async (locale, question) => {
      await close();
      await open({
        select: async () => ({ status: 'unknown', slots: [] }),
      });
      const { status, body } = await ask({ locale, question, history: [] });
      expect(status).toBe(200);
      expect(body.status).toBe('answer');
      expect(body.claims.map(({ id }) => id)).toEqual([CLAIM]);
      expect(body.sources).toEqual([SOURCE(locale)]);
    },
  );

  it.each(unsupported)(
    '%s "%s" does not reach the stack fact',
    (locale, question) => {
      const { fallback } = prepareQuestion(question, locale);
      expect(fallback.claims.map(({ id }) => id)).not.toContain(CLAIM);
    },
  );
});
