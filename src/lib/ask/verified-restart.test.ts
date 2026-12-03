// R1: the restart evidence is judged on the typed *after* instance; the
// before/after pair is recorded separately.
import { describe, expect, it } from 'vitest';
import {
  COLD_RESTART_READY_TIMEOUT_MS,
  coldReadyTimeoutMs,
  profileByName,
  verifiedRestart,
  type Instance,
  type RestartResult,
} from '../../../tests/ask/llama-server.ts';

const PROFILE = profileByName('qwen3-1.7b');
const OTHER = 'f'.repeat(64);
const READY_MS = 1_234;
const before: Instance = { pid: 1, startTime: 'a' };
const after: Instance = {
  pid: 2,
  startTime: 'b',
  ggufSha256: PROFILE.ggufSha256,
  templateSha256: PROFILE.templateSha256,
};
const ready = (over: Partial<Instance> = {}): RestartResult => ({
  ready: true,
  ms: READY_MS,
  instance: { before, after: { ...after, ...over } },
  profile: {} as never,
});

describe('verifiedRestart', () => {
  it('records before and after apart and keeps the restart time', () => {
    expect(verifiedRestart(PROFILE, ready())).toEqual({
      ok: true,
      ms: READY_MS,
      instance: { before, after },
    });
  });

  it('judges the after instance, not the before pair', () => {
    // The before probe knows no digests; only the after must match.
    expect(verifiedRestart(PROFILE, ready()).ok).toBe(true);
    const wrong = verifiedRestart(PROFILE, ready({ ggufSha256: OTHER }));
    expect(wrong).toEqual({
      ok: false,
      error: expect.stringMatching(/weights/),
    });
    const template = verifiedRestart(PROFILE, ready({ templateSha256: OTHER }));
    expect(template).toEqual({
      ok: false,
      error: expect.stringMatching(/template/),
    });
  });

  it('passes a failed restart on with its own error', () => {
    expect(
      verifiedRestart(PROFILE, { ready: false, error: 'not ready' }),
    ).toEqual({ ok: false, error: 'not ready' });
  });

  it('refuses without a reviewed profile', () => {
    expect(verifiedRestart(null, ready())).toEqual({
      ok: false,
      error: expect.stringMatching(/no reviewed profile/),
    });
  });
});

describe('coldReadyTimeoutMs', () => {
  it('is the reviewed budget unless the test seam sets a whole one', () => {
    expect(coldReadyTimeoutMs({})).toBe(COLD_RESTART_READY_TIMEOUT_MS);
    expect(coldReadyTimeoutMs({ ASK_EVAL_COLD_READY_TIMEOUT_MS: '' })).toBe(
      COLD_RESTART_READY_TIMEOUT_MS,
    );
    expect(coldReadyTimeoutMs({ ASK_EVAL_COLD_READY_TIMEOUT_MS: '250' })).toBe(
      250,
    );
  });

  it.each(['0', '-5', '1.5', 'abc', ' 5'])('refuses %j', (value) => {
    expect(() =>
      coldReadyTimeoutMs({ ASK_EVAL_COLD_READY_TIMEOUT_MS: value }),
    ).toThrow(/ASK_EVAL_COLD_READY_TIMEOUT_MS/);
  });
});
