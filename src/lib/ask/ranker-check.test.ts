import { describe, expect, it, vi } from 'vitest';
import {
  RANKER_RETRY,
  RankerCorpusError,
  RankerUnavailableError,
  assertRankerCorpus,
  probeRankerCorpus,
  retryDelay,
  waitForRankerCorpus,
} from '../../../tests/ask/ranker-check.ts';
import { corpusVersion } from './version';

const signal = () => AbortSignal.timeout(1_000);

describe('ranker corpus check', () => {
  it('accepts a ranker built from the current facts', async () => {
    const rank = vi.fn(async () => ({ corpusVersion, ids: [] }));
    await expect(assertRankerCorpus(rank, signal())).resolves.toBeUndefined();
    expect(rank).toHaveBeenCalledOnce();
  });

  it('names both versions when the ranker is stale', async () => {
    const rank = async () => ({ corpusVersion: 'old-corpus', ids: [] });
    await expect(assertRankerCorpus(rank, signal())).rejects.toThrow(
      new RegExp(`old-corpus.*${corpusVersion}.*restart`, 's'),
    );
  });

  it.each([
    ['no reply', null],
    ['a reply without a version', { ids: [] }],
  ])('rejects %s', async (_, reply) => {
    await expect(
      assertRankerCorpus(async () => reply, signal()),
    ).rejects.toThrow(/ranker/i);
  });

  it('reports an unreachable ranker', async () => {
    const rank = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    await expect(assertRankerCorpus(rank, signal())).rejects.toThrow(
      /ranker.*ECONNREFUSED/s,
    );
  });
});

const fresh = { corpusVersion, ids: [] };
const refused = () => null; // what httpRanker returns for a 503 or 429
const down = async () => {
  throw new Error('connect ECONNREFUSED');
};

describe('probeRankerCorpus', () => {
  it('accepts the current corpus', async () => {
    expect(await probeRankerCorpus(async () => fresh, signal())).toEqual({
      status: 'ok',
    });
  });

  it.each([
    ['an HTTP failure (503, 429)', async () => refused()],
    ['an empty body', async () => ''],
    ['a body that is not an object', async () => 'ok'],
    ['an object without a corpus version', async () => ({ ids: [] })],
    [
      'a timeout',
      async () => Promise.reject(new DOMException('t', 'TimeoutError')),
    ],
    ['a connection that is refused', down],
  ])('treats %s as transient', async (_, rank) => {
    expect(await probeRankerCorpus(rank, signal())).toMatchObject({
      status: 'unavailable',
    });
  });

  it.each([
    ['another catalogue', 'old-corpus'],
    ['a corpus version of another type', 123],
    ['an empty corpus version', ''],
  ])('treats %s as a mismatch', async (_, version) => {
    const result = await probeRankerCorpus(
      async () => ({ corpusVersion: version, ids: [] }),
      signal(),
    );
    expect(result).toMatchObject({ status: 'mismatch' });
  });
});

describe('assertRankerCorpus error kinds', () => {
  it('throws RankerUnavailableError for transient failures', async () => {
    await expect(
      assertRankerCorpus(async () => refused(), signal()),
    ).rejects.toBeInstanceOf(RankerUnavailableError);
  });

  it('throws RankerCorpusError only for a version mismatch', async () => {
    await expect(
      assertRankerCorpus(
        async () => ({ corpusVersion: 'old', ids: [] }),
        signal(),
      ),
    ).rejects.toBeInstanceOf(RankerCorpusError);
  });
});

describe('retryDelay', () => {
  it('doubles from the base and stops at the cap', () => {
    const delays = Array.from({ length: RANKER_RETRY.attempts }, (_, n) =>
      retryDelay(n),
    );
    expect(delays[0]).toBe(RANKER_RETRY.baseMs);
    expect(delays[1]).toBe(RANKER_RETRY.baseMs * 2);
    expect(Math.max(...delays)).toBe(RANKER_RETRY.maxMs);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
  });
});

describe('waitForRankerCorpus', () => {
  it('returns at once for a ranker that is ready', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await waitForRankerCorpus(async () => fresh, { sleep });
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['a 503', async () => refused()],
    [
      'a timeout',
      async () => Promise.reject(new DOMException('t', 'TimeoutError')),
    ],
  ])('recovers after %s without giving up', async (_, first) => {
    const rank = vi.fn().mockImplementationOnce(first).mockResolvedValue(fresh);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await waitForRankerCorpus(rank, { sleep });
    expect(rank).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(RANKER_RETRY.baseMs);
  });

  it('gives up with the unavailable error after the bounded attempts', async () => {
    const rank = vi.fn(down);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await expect(waitForRankerCorpus(rank, { sleep })).rejects.toBeInstanceOf(
      RankerUnavailableError,
    );
    expect(rank).toHaveBeenCalledTimes(RANKER_RETRY.attempts);
    expect(sleep).toHaveBeenCalledTimes(RANKER_RETRY.attempts - 1);
  });

  it('refuses a mismatch immediately, without waiting', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await expect(
      waitForRankerCorpus(async () => ({ corpusVersion: 'old', ids: [] }), {
        sleep,
      }),
    ).rejects.toBeInstanceOf(RankerCorpusError);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('refuses a mismatch that follows a transient failure', async () => {
    const rank = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ corpusVersion: 'old', ids: [] });
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    await expect(waitForRankerCorpus(rank, { sleep })).rejects.toBeInstanceOf(
      RankerCorpusError,
    );
    expect(sleep).toHaveBeenCalledTimes(1);
  });
});
