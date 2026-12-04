// The evaluator's model-free diagnostics run in a clean shell: the runtime
// settings are read only by the modes that call a model.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const SMOKE_TIMEOUT_MS = 60_000;
const evaluate = (...flags: string[]) => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(ASK_|OLLAMA_)/.test(name),
    ),
  );
  return spawnSync(process.execPath, ['tests/ask/evaluate.ts', ...flags], {
    encoding: 'utf8',
    env,
    timeout: SMOKE_TIMEOUT_MS,
  });
};

describe('evaluator in a clean environment', () => {
  it(
    'scores --index --original with no runtime variable and says it is a diagnostic',
    () => {
      const run = evaluate('--index', '--original');
      expect(run.stderr).not.toMatch(/ASK_LLAMA_URL|ASK_MODEL_RUNTIME/);
      expect(run.stdout).toMatch(/^index approved /m);
      expect(run.stdout).toMatch(/DIAGNOSTIC run, not a release certification/);
      expect(run.stdout).not.toMatch(/thresholds passed/);
    },
    SMOKE_TIMEOUT_MS,
  );

  it(
    'still requires the runtime settings for a model-backed mode',
    () => {
      const run = evaluate('--lexical', '--original');
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(
        /ASK_LLAMA_URL is required for ASK_MODEL_RUNTIME=llama-server/,
      );
    },
    SMOKE_TIMEOUT_MS,
  );
});
