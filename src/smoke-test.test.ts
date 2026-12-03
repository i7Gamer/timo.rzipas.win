import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(
  new URL('../deploy/smoke-test.sh', import.meta.url),
);
const fixture = fileURLToPath(
  new URL('./fixtures/smoke-curl.mjs', import.meta.url),
);

const RUN_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 15_000;

interface Request {
  path: string;
  ready: boolean;
  http: number;
  transport: number;
  args: string[];
}

function smoke(mode: string) {
  const directory = mkdtempSync(join(tmpdir(), 'portfolio-smoke-'));
  try {
    const journal = join(directory, 'requests.jsonl');
    writeFileSync(journal, '');
    writeFileSync(
      join(directory, 'curl'),
      '#!/bin/sh\nexec "$SMOKE_NODE" "$SMOKE_FIXTURE" "$@"\n',
      { mode: 0o700 },
    );
    // Exercise all readiness attempts without spending their real delay.
    writeFileSync(join(directory, 'sleep'), '#!/bin/sh\nexit 0\n', {
      mode: 0o700,
    });
    const result = spawnSync('bash', [script, 'https://smoke.invalid'], {
      env: {
        ...process.env,
        BASH_ENV: '',
        PATH: [directory, process.env.PATH].join(delimiter),
        SMOKE_NODE: process.execPath,
        SMOKE_FIXTURE: fixture,
        SMOKE_JOURNAL: journal,
        SMOKE_MODE: mode,
        TMPDIR: directory,
      },
      encoding: 'utf8',
      timeout: RUN_TIMEOUT_MS,
    });
    if (result.error) throw result.error;
    return {
      ...result,
      requests: readFileSync(journal, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Request),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// The production smoke is a POSIX Bash command and CI runs it on Linux.
// Do not require Bash, executable shebangs or Perl for Windows dev tests.
describe.skipIf(process.platform === 'win32')('release smoke transport', () => {
  it.each([
    ['partial-200', '/', 200],
    ['partial-404', '/nope', 404],
  ] as const)(
    'rejects an incomplete HTTP response (%s)',
    (mode, path, http) => {
      const result = smoke(mode);
      expect(result.status, result.stdout).toBe(18);
      expect(result.requests.at(-1)).toMatchObject({
        path,
        http,
        transport: 18,
      });
      expect(result.stderr).toContain(`request ${path}: curl exited 18`);
      expect(result.stdout).not.toContain('all checks passed');
    },
    TEST_TIMEOUT_MS,
  );

  it.each(['unavailable', 'redirect'])(
    'stops after the readiness attempts when %s',
    (mode) => {
      const result = smoke(mode);
      expect(result.status, result.stdout).toBe(1);
      expect(result.stderr).toContain(
        '/healthz did not return a complete HTTP 200',
      );
      expect(result.requests).toHaveLength(20);
      expect(result.requests.every(({ ready }) => ready)).toBe(true);
      expect(result.stdout).not.toContain('all checks passed');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'retries readiness and accepts completed intentional HTTP 404s',
    () => {
      const result = smoke('warming');
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('all checks passed');
      const probes = result.requests.filter(({ ready }) => ready);
      expect(result.requests.slice(0, 3)).toEqual(probes);
      expect(probes.map(({ http }) => http)).toEqual([503, 200, 200]);
      expect(probes[1].transport).toBe(28);
      expect(probes[2].transport).toBe(0);
      for (const path of ['/nope', '/404.html', '/status.json']) {
        expect(result.requests).toContainEqual(
          expect.objectContaining({ path, http: 404, transport: 0 }),
        );
      }
      for (const { args, ready } of result.requests) {
        expect(args[0]).toBe('--disable');
        for (const flag of ['--connect-timeout', '--max-time']) {
          expect(args).toContain(flag);
          const limit = Number(args[args.indexOf(flag) + 1]);
          expect(limit).toBeGreaterThan(0);
          const maximum = flag === '--connect-timeout' ? 2 : 5;
          expect(limit).toBeLessThanOrEqual(ready ? 1 : maximum);
        }
      }
    },
    TEST_TIMEOUT_MS,
  );
});
