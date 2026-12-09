import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RANK_PORT,
  httpRanker,
  rankedCandidates,
  type RankFacts,
} from '../../../services/ask/granite.ts';
import {
  RANKER_RETRY,
  retryDelay,
} from '../../../services/ask/ranker-check.ts';
import {
  connectRanker,
  loopbackRankerOrigin,
  parseRankPort,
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
  const noSleep = vi.fn(async () => {});
  const fresh = { corpusVersion, ids: [] };
  const stale = { corpusVersion: 'old-corpus', ids: [] };
  const args = [['spotify-python'], new AbortController().signal] as const;
  const ask = (rank: RankFacts) => rank('q', 'en', ...args);

  it('keeps a ranker serving the current corpus', async () => {
    const rank = vi.fn(async () => fresh);
    const sink = log();
    const connection = await connectRanker(rank, sink, { sleep: noSleep });
    await connection.settled;
    expect(await ask(connection.rank!)).toEqual(fresh);
    expect(sink.error).not.toHaveBeenCalled();
    expect(sink.log).toHaveBeenCalledWith(
      expect.stringContaining(corpusVersion),
    );
    expect(noSleep).not.toHaveBeenCalled();
  });

  it('drops a ranker serving another corpus at once and says so', async () => {
    const rank = vi.fn(async () => stale);
    const sink = log();
    const connection = await connectRanker(rank, sink, { sleep: noSleep });
    await connection.settled;
    expect(connection.rank).toBeUndefined();
    expect(sink.error).toHaveBeenCalledWith(
      expect.stringMatching(/old-corpus.*without the ranker/s),
    );
    expect(rank).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 503', async () => null],
    [
      'a refused connection',
      async () => Promise.reject(new Error('ECONNREFUSED')),
    ],
    [
      'a timeout',
      async () => Promise.reject(new DOMException('t', 'TimeoutError')),
    ],
    ['an empty body', async () => ''],
  ])(
    'keeps the ranker after %s and recovers when it answers',
    async (_, first) => {
      const rank = vi
        .fn()
        .mockImplementationOnce(first)
        .mockResolvedValue(fresh);
      const sink = log();
      const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
      const connection = await connectRanker(rank, sink, { sleep });
      expect(connection.rank).toBeDefined();
      expect(sink.error).toHaveBeenCalledWith(
        expect.stringMatching(/not reachable yet/),
      );
      await connection.settled;
      expect(sleep).toHaveBeenCalledExactlyOnceWith(RANKER_RETRY.baseMs);
      expect(sink.log).toHaveBeenCalledWith(
        expect.stringContaining(corpusVersion),
      );
      expect(await ask(connection.rank!)).toEqual(fresh);
    },
  );

  it('retries with growing, capped delays and then stops asking', async () => {
    const rank = vi.fn(async () => null);
    const sink = log();
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const connection = await connectRanker(rank, sink, { sleep });
    await connection.settled;
    expect(rank).toHaveBeenCalledTimes(RANKER_RETRY.attempts);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual(
      Array.from({ length: RANKER_RETRY.attempts - 1 }, (_, n) =>
        retryDelay(n),
      ),
    );
    expect(sink.error).toHaveBeenLastCalledWith(
      expect.stringMatching(/giving up/i),
    );
    expect(connection.rank).toBeDefined();
  });

  it('refuses the ranker when a retry finds another corpus', async () => {
    const rank = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(stale);
    const sink = log();
    const connection = await connectRanker(rank, sink, { sleep: noSleep });
    await connection.settled;
    expect(sink.error).toHaveBeenLastCalledWith(
      expect.stringMatching(/old-corpus.*without the ranker/s),
    );
    rank.mockClear();
    expect(await ask(connection.rank!)).toBeNull();
    expect(rank).not.toHaveBeenCalled();
  });

  it('does not log recovery for a ranker that never recovers', async () => {
    const sink = log();
    const connection = await connectRanker(async () => null, sink, {
      sleep: noSleep,
    });
    await connection.settled;
    expect(sink.log).not.toHaveBeenCalled();
  });

  it('never turns wrong-corpus replies into evidence, before or after a pass', async () => {
    let reply: unknown = fresh;
    const rank = vi.fn(async () => reply);
    const connection = await connectRanker(rank, log(), { sleep: noSleep });
    await connection.settled;
    const ids = ['spotify-python'];
    const evidence = () =>
      rankedCandidates(
        connection.rank!,
        'q',
        'en',
        ids,
        new AbortController().signal,
      );
    reply = { corpusVersion, ids };
    expect((await evidence()).map((fact) => fact.id)).toEqual(ids);
    reply = { corpusVersion: 'old-corpus', ids };
    expect(await evidence()).toEqual([]);
  });
});

describe('parseRankPort', () => {
  it('leaves an unset port to the default', () => {
    expect(parseRankPort(undefined, 'ASK_RANK_PORT')).toBeUndefined();
  });
  it.each([
    ['1', 1],
    ['4535', 4535],
    ['65535', 65535],
  ])('accepts %s', (value, port) => {
    expect(parseRankPort(value, 'ASK_RANK_PORT')).toBe(port);
  });
  it.each(['', '0', '65536', '-1', '45.5', 'abc', '4535x', ' 4535', '123456'])(
    'refuses %j and names the setting',
    (value) => {
      expect(() => parseRankPort(value, 'ASK_RANK_PORT')).toThrow(
        /ASK_RANK_PORT must be a TCP port/,
      );
    },
  );
});

describe('loopbackRankerOrigin', () => {
  it('names the worker by port, defaulting to its own', () => {
    expect(loopbackRankerOrigin(4535)).toBe('http://127.0.0.1:4535');
    expect(loopbackRankerOrigin()).toBe(
      `http://127.0.0.1:${DEFAULT_RANK_PORT}`,
    );
  });
});

describe('connectRanker, ranker still in use', () => {
  const sink = () => ({ log: vi.fn(), error: vi.fn() });
  const noSleep = vi.fn(async () => {});
  const fresh = { corpusVersion, ids: [] };
  const stale = { corpusVersion: 'old-corpus', ids: [] };

  it('is active for a ranker serving the current corpus', async () => {
    const connection = await connectRanker(async () => fresh, sink(), {
      sleep: noSleep,
    });
    expect(connection.active()).toBe(true);
  });

  it('is inactive when the first check refuses the corpus', async () => {
    const connection = await connectRanker(async () => stale, sink(), {
      sleep: noSleep,
    });
    expect(connection.active()).toBe(false);
  });

  it('stays active while the ranker is only unreachable', async () => {
    const connection = await connectRanker(async () => null, sink(), {
      sleep: noSleep,
    });
    await connection.settled;
    expect(connection.active()).toBe(true);
  });

  it('turns inactive after a late corpus mismatch', async () => {
    const rank = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(stale);
    const connection = await connectRanker(rank, sink(), { sleep: noSleep });
    await connection.settled;
    expect(connection.active()).toBe(false);
  });

  it('turns active-state back never: a recovered ranker stays active', async () => {
    const rank = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(fresh);
    const connection = await connectRanker(rank, sink(), { sleep: noSleep });
    await connection.settled;
    expect(connection.active()).toBe(true);
  });
});
