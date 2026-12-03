import { describe, expect, it, vi } from 'vitest';
import { chooseEvaluatorRanker } from '../../../tests/ask/ranker-source';

const URL_ORIGIN = 'http://ask-ranker:4515';
const NATIVE_PORT = 4535;

function factories() {
  const viaHttp = vi.fn();
  const viaLoopback = vi.fn();
  return {
    viaHttp,
    viaLoopback,
    http: vi.fn(() => viaHttp),
    local: vi.fn(() => viaLoopback),
  };
}

describe('chooseEvaluatorRanker', () => {
  it('reaches a ranker service through ASK_RANKER_URL', () => {
    const make = factories();
    const rank = chooseEvaluatorRanker(
      { url: URL_ORIGIN, graniteLocal: false, rankPort: undefined },
      make,
    );
    expect(rank).toBe(make.viaHttp);
    expect(make.http).toHaveBeenCalledWith(URL_ORIGIN);
    expect(make.local).not.toHaveBeenCalled();
  });

  it('keeps the loopback worker when no URL is set', () => {
    const make = factories();
    const rank = chooseEvaluatorRanker(
      { url: undefined, graniteLocal: true, rankPort: NATIVE_PORT },
      make,
    );
    expect(rank).toBe(make.viaLoopback);
    expect(make.local).toHaveBeenCalledWith(NATIVE_PORT);
    expect(make.http).not.toHaveBeenCalled();
  });

  it('treats an empty URL as unset', () => {
    const make = factories();
    chooseEvaluatorRanker(
      { url: '', graniteLocal: true, rankPort: undefined },
      make,
    );
    expect(make.local).toHaveBeenCalledWith(undefined);
    expect(make.http).not.toHaveBeenCalled();
  });

  it('rejects an invalid URL', () => {
    for (const url of [
      'ranker',
      'https://ask-ranker:4515',
      `${URL_ORIGIN}/rank`,
    ])
      expect(() =>
        chooseEvaluatorRanker(
          { url, graniteLocal: false, rankPort: undefined },
          factories(),
        ),
      ).toThrow(/ASK_RANKER_URL/);
  });

  it('refuses --rank-port together with ASK_RANKER_URL', () => {
    expect(() =>
      chooseEvaluatorRanker(
        { url: URL_ORIGIN, graniteLocal: false, rankPort: NATIVE_PORT },
        factories(),
      ),
    ).toThrow(/--rank-port.*ASK_RANKER_URL/);
  });

  it('refuses ASK_GRANITE=local together with ASK_RANKER_URL', () => {
    expect(() =>
      chooseEvaluatorRanker(
        { url: URL_ORIGIN, graniteLocal: true, rankPort: undefined },
        factories(),
      ),
    ).toThrow(/ASK_GRANITE=local/);
  });
});
