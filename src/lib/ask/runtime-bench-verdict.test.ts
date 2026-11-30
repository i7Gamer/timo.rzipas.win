import { describe, expect, it } from 'vitest';
import {
  ACCURACY_GAIN_MIN,
  SPEEDUP_MIN,
  WARM_P95_LIMIT_MS,
} from '../../../tests/ask/runtime-bench/config.ts';
import {
  decideVerdict,
  type WarmStats,
} from '../../../tests/ask/runtime-bench/verdict.ts';

// With no explicit all-attempt p95, every attempt completed: it equals p95Ms.
const stats = (overrides: Partial<WarmStats> = {}): WarmStats => {
  const p95Ms = 'p95Ms' in overrides ? (overrides.p95Ms ?? null) : 1_000;
  return {
    accuracy: 0.8,
    unsupported: 2,
    p95Ms,
    allAttemptP95Ms: p95Ms,
    completionRate: 1,
    ...overrides,
  };
};
const SMALL = 'ollama/qwen3-1.7b';
const BIG = 'ollama/qwen3-4b-2507';
const LL_SMALL = 'llama-server/qwen3-1.7b';
const LL_BIG = 'llama-server/qwen3-4b-2507';

describe('named thresholds', () => {
  it('match Timo’s rules', () => {
    expect(ACCURACY_GAIN_MIN).toBe(0.05);
    expect(WARM_P95_LIMIT_MS).toBe(2_000);
    expect(SPEEDUP_MIN).toBeGreaterThan(0);
  });
});

describe('model choice', () => {
  const base = { [SMALL]: stats() };

  it('prefers 4B when it is more accurate, no less supported and fast', () => {
    const verdict = decideVerdict({
      ...base,
      [BIG]: stats({ accuracy: 0.9, unsupported: 2, p95Ms: 1_999 }),
    });
    expect(verdict).toMatchObject({
      model: 'qwen3-4b-2507',
      runtime: 'ollama',
    });
    expect(verdict.line).toContain('4B');
  });

  it('accepts exactly the minimum accuracy gain', () => {
    const verdict = decideVerdict({
      [SMALL]: stats({ accuracy: 0.55 }),
      [BIG]: stats({ accuracy: 0.6 }),
    });
    expect(verdict.model).toBe('qwen3-4b-2507');
  });

  it('keeps 1.7B when the accuracy gain is too small', () => {
    const verdict = decideVerdict({
      [SMALL]: stats({ accuracy: 0.8 }),
      [BIG]: stats({ accuracy: 0.84 }),
    });
    expect(verdict.model).toBe('qwen3-1.7b');
    expect(verdict.reasons.join(' ')).toMatch(/accuracy/);
  });

  it('keeps 1.7B when 4B gives more unsupported answers', () => {
    const verdict = decideVerdict({
      [SMALL]: stats({ unsupported: 1 }),
      [BIG]: stats({ accuracy: 0.95, unsupported: 2 }),
    });
    expect(verdict.model).toBe('qwen3-1.7b');
    expect(verdict.reasons.join(' ')).toMatch(/unsupported/);
  });

  it('keeps 1.7B when 4B warm p95 is not under the limit', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [BIG]: stats({ accuracy: 0.95, p95Ms: WARM_P95_LIMIT_MS }),
    });
    expect(verdict.model).toBe('qwen3-1.7b');
    expect(verdict.reasons.join(' ')).toMatch(/p95/);
  });

  it('keeps 1.7B when 4B has no warm p95', () => {
    const verdict = decideVerdict({
      [SMALL]: stats(),
      [BIG]: stats({ accuracy: 0.95, p95Ms: null }),
    });
    expect(verdict.model).toBe('qwen3-1.7b');
  });

  it('keeps 1.7B when an accuracy is unknown', () => {
    expect(
      decideVerdict({
        [SMALL]: stats({ accuracy: null }),
        [BIG]: stats({ accuracy: 0.95 }),
      }).model,
    ).toBe('qwen3-1.7b');
    expect(
      decideVerdict({
        [SMALL]: stats(),
        [BIG]: stats({ accuracy: null }),
      }).model,
    ).toBe('qwen3-1.7b');
  });

  it('keeps 1.7B and says so when 4B was not measured', () => {
    const verdict = decideVerdict({ [SMALL]: stats() });
    expect(verdict).toMatchObject({ model: 'qwen3-1.7b', runtime: 'ollama' });
    expect(verdict.reasons.join(' ')).toMatch(/not measured/);
  });

  it('reports missing baseline data without choosing 4B', () => {
    const verdict = decideVerdict({});
    expect(verdict).toMatchObject({ model: 'qwen3-1.7b', runtime: 'ollama' });
    expect(verdict.reasons.join(' ')).toMatch(/not measured/);
  });
});

describe('runtime choice', () => {
  const ollama = { [SMALL]: stats({ p95Ms: 1_000 }) };

  it('keeps Ollama without llama-server results', () => {
    const verdict = decideVerdict(ollama);
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.line).toMatch(/keep Ollama/i);
  });

  it('switches for a meaningful speedup without losing correctness', () => {
    const verdict = decideVerdict({
      ...ollama,
      [LL_SMALL]: stats({ p95Ms: 1_000 * (1 - SPEEDUP_MIN) }),
    });
    expect(verdict).toMatchObject({
      runtime: 'llama-server',
      model: 'qwen3-1.7b',
    });
    expect(verdict.line).toMatch(/llama-server/);
  });

  it('keeps Ollama when the speedup is too small', () => {
    const verdict = decideVerdict({
      ...ollama,
      [LL_SMALL]: stats({ p95Ms: 900 }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/speedup/);
  });

  it('keeps Ollama when llama-server loses accuracy', () => {
    const verdict = decideVerdict({
      ...ollama,
      [LL_SMALL]: stats({ p95Ms: 100, accuracy: 0.79 }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/accuracy/);
  });

  it('keeps Ollama when llama-server adds unsupported answers', () => {
    const verdict = decideVerdict({
      ...ollama,
      [LL_SMALL]: stats({ p95Ms: 100, unsupported: 3 }),
    });
    expect(verdict.runtime).toBe('ollama');
    expect(verdict.reasons.join(' ')).toMatch(/unsupported/);
  });

  it('keeps Ollama when a p95 or accuracy is missing', () => {
    for (const bad of [
      stats({ p95Ms: null }),
      stats({ accuracy: null, p95Ms: 100 }),
    ])
      expect(decideVerdict({ ...ollama, [LL_SMALL]: bad }).runtime).toBe(
        'ollama',
      );
    expect(
      decideVerdict({
        [SMALL]: stats({ p95Ms: null }),
        [LL_SMALL]: stats({ p95Ms: 100 }),
      }).runtime,
    ).toBe('ollama');
  });

  it('can pick 4B on llama-server when only it makes 4B fast enough', () => {
    const verdict = decideVerdict({
      [SMALL]: stats({ p95Ms: 1_500 }),
      [BIG]: stats({ accuracy: 0.95, p95Ms: 3_000 }),
      [LL_SMALL]: stats({ p95Ms: 1_000 }),
      [LL_BIG]: stats({ accuracy: 0.95, p95Ms: 1_000 }),
    });
    expect(verdict).toMatchObject({
      runtime: 'llama-server',
      model: 'qwen3-4b-2507',
    });
  });

  it('compares the chosen model of each runtime', () => {
    const verdict = decideVerdict({
      [SMALL]: stats({ p95Ms: 1_000 }),
      [BIG]: stats({ accuracy: 0.95, p95Ms: 1_900 }),
      [LL_SMALL]: stats({ p95Ms: 300 }),
      [LL_BIG]: stats({ accuracy: 0.95, p95Ms: 2_500 }),
    });
    // Ollama picks 4B (1.9 s); llama-server picks 1.7B and loses accuracy.
    expect(verdict).toMatchObject({
      runtime: 'ollama',
      model: 'qwen3-4b-2507',
    });
  });
});
