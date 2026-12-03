import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpRanker } from '../../../services/ask/granite.ts';
import {
  connectRanker,
  parseRankerUrl,
  rankerMode,
} from '../../../services/ask/ranker-url.ts';
import { corpusVersion } from './version';

const RANKER_URL = 'http://ask-ranker:4515';
const SIGNAL_MS = 1_000;
const signal = () => AbortSignal.timeout(SIGNAL_MS);

afterEach(() => vi.unstubAllGlobals());

describe('parseRankerUrl', () => {
  it.each([undefined, ''])('treats %j as not configured', (value) => {
    expect(parseRankerUrl(value)).toBeUndefined();
  });

  it.each([
    [RANKER_URL, RANKER_URL],
    [`${RANKER_URL}/`, RANKER_URL],
    ['http://192.0.2.7:4515', 'http://192.0.2.7:4515'],
  ])('accepts %s', (value, expected) => {
    expect(parseRankerUrl(value)).toBe(expected);
  });

  it.each([
    ['not a url', 'ASK_RANKER_URL'],
    ['https://ask-ranker:4515', 'http'],
    ['ftp://ask-ranker:4515', 'http'],
    ['http://user:secret@ask-ranker:4515', 'credentials'],
    ['http://ask-ranker:4515/rank', 'origin'],
    ['http://ask-ranker:4515/?a=1', 'origin'],
    ['http://ask-ranker:4515/#x', 'origin'],
  ])('rejects %s', (value, hint) => {
    expect(() => parseRankerUrl(value)).toThrow(new RegExp(hint));
  });
});

describe('rankerMode', () => {
  it('runs without a ranker by default', () => {
    expect(
      rankerMode({ container: true, graniteLocal: false, url: undefined }),
    ).toBe('none');
  });

  it('uses the loopback worker for the native Granite profile', () => {
    expect(
      rankerMode({ container: false, graniteLocal: true, url: undefined }),
    ).toBe('loopback');
  });

  it.each([true, false])(
    'uses a configured service URL (container %s)',
    (container) => {
      expect(
        rankerMode({ container, graniteLocal: false, url: RANKER_URL }),
      ).toBe('service');
    },
  );

  it('refuses the loopback profile in a container', () => {
    expect(() =>
      rankerMode({ container: true, graniteLocal: true, url: undefined }),
    ).toThrow(/ASK_RANKER_URL/);
  });

  it('refuses both a loopback profile and a service URL', () => {
    expect(() =>
      rankerMode({ container: false, graniteLocal: true, url: RANKER_URL }),
    ).toThrow(/ASK_RANKER_URL/);
  });
});

describe('httpRanker', () => {
  it('posts the ranking request to the service and returns its reply', async () => {
    const reply = { corpusVersion, ids: ['spotify-python'] };
    const fetchStub = vi.fn(async () => Response.json(reply));
    vi.stubGlobal('fetch', fetchStub);
    const ids = ['spotify-python'];
    expect(await httpRanker(RANKER_URL)('q', 'en', ids, signal())).toEqual(
      reply,
    );
    const [url, init] = fetchStub.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`${RANKER_URL}/rank`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(init.body as string)).toEqual({
      question: 'q',
      locale: 'en',
      ids,
    });
  });

  it('returns null for a failing service', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x', { status: 503 })),
    );
    expect(await httpRanker(RANKER_URL)('q', 'en', ['a'], signal())).toBeNull();
  });
});

describe('connectRanker', () => {
  const log = () => ({ log: vi.fn(), error: vi.fn() });

  it('keeps a ranker serving the current corpus', async () => {
    const rank = vi.fn(async () => ({ corpusVersion, ids: [] }));
    const sink = log();
    expect(await connectRanker(rank, sink, signal())).toBe(rank);
    expect(sink.error).not.toHaveBeenCalled();
    expect(sink.log).toHaveBeenCalledWith(
      expect.stringContaining(corpusVersion),
    );
  });

  it('drops a ranker serving another corpus and says so', async () => {
    const rank = async () => ({ corpusVersion: 'old-corpus', ids: [] });
    const sink = log();
    expect(await connectRanker(rank, sink, signal())).toBeUndefined();
    expect(sink.error).toHaveBeenCalledWith(
      expect.stringMatching(/old-corpus.*without the ranker/s),
    );
  });

  it('keeps an unreachable ranker, which may start later, and says so', async () => {
    const rank = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const sink = log();
    expect(await connectRanker(rank, sink, signal())).toBe(rank);
    expect(sink.error).toHaveBeenCalledWith(
      expect.stringMatching(/ECONNREFUSED.*lexical/s),
    );
  });
});
