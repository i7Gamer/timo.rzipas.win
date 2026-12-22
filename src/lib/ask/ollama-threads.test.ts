import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OLLAMA_THREADS,
  ollamaThreads,
} from '../../../services/ask/ollama.ts';

describe('Ollama thread count', () => {
  it('defaults to four threads', () => {
    expect(DEFAULT_OLLAMA_THREADS).toBe(4);
    expect(ollamaThreads({})).toBe(DEFAULT_OLLAMA_THREADS);
  });

  it.each([
    ['1', 1],
    ['6', 6],
    ['16', 16],
  ])('uses ASK_OLLAMA_THREADS=%s', (value, expected) => {
    expect(ollamaThreads({ ASK_OLLAMA_THREADS: value })).toBe(expected);
  });

  it.each(['0', '-2', '2.5', 'four', '', '1000'])(
    'falls back to the default for %j',
    (value) => {
      expect(ollamaThreads({ ASK_OLLAMA_THREADS: value })).toBe(
        DEFAULT_OLLAMA_THREADS,
      );
    },
  );
});
