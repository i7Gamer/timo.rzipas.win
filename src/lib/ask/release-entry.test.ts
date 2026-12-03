// The real release entry point (tests/ask/release.ts) as a child process, with
// no Docker and no model server: the evaluator phases cannot run, so the
// receipt must be diagnostics only, exit 1, and the owned forwarder gone.
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const RELEASE = fileURLToPath(
  new URL('../../../tests/ask/release.ts', import.meta.url),
);
const TIMEOUT_MS = 60_000;
const LOCALHOST = '127.0.0.1';
const DIGEST = 'c'.repeat(64);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/** A readable key file; the content is a test value. */
const keyFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-key-'));
  dirs.push(dir);
  const file = join(dir, 'key');
  writeFileSync(file, 'test-key');
  return file;
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, LOCALHOST, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const canBind = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, LOCALHOST, () => server.close(() => resolve(true)));
  });

function release(args: string[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-entry-'));
  dirs.push(dir);
  const receipt = join(dir, 'receipt.json');
  const run = spawnSync(
    process.execPath,
    [RELEASE, '--receipt', receipt, ...args],
    {
      env: {
        ...process.env,
        ASK_RELEASE_LEASE_DIR: join(dir, 'leases'),
        ...env,
      },
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
    },
  );
  return { run, receipt };
}

describe('release entry point', () => {
  it('refuses a command line without a candidate before anything starts', () => {
    const { run } = release(['--http', 'http://127.0.0.1:1']);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/--candidate-sha/);
  });

  it('refuses a llama-server with no way to be cut', () => {
    const { run } = release(['--candidate-sha', 'abc'], {
      ASK_MODEL_RUNTIME: 'llama-server',
      ASK_LLAMA_URL: 'http://192.0.2.55:8080',
      ASK_LLAMA_API_KEY_FILE: keyFile(),
      ASK_LLAMA_MODEL_ALIAS: `qwen3-1.7b@sha256-${DIGEST}`,
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/ASK_LLAMA_URL/);
  });

  it(
    'fails closed and frees the owned forwarder when the phases cannot run',
    async () => {
      const port = await freePort();
      const { run, receipt } = release(
        [
          '--candidate-sha',
          'abc',
          '--recovery-proxy',
          `http://${LOCALHOST}:${port}`,
          '--recovery-proxy-bind',
          LOCALHOST,
        ],
        {
          ASK_MODEL_RUNTIME: 'llama-server',
          ASK_LLAMA_URL: 'http://192.0.2.55:8080',
          ASK_LLAMA_API_KEY_FILE: keyFile(),
          ASK_LLAMA_MODEL_ALIAS: `qwen3-1.7b@sha256-${DIGEST}`,
        },
      );
      expect(run.status).toBe(1);
      const written = JSON.parse(readFileSync(receipt, 'utf8'));
      expect(written.releasable).toBe(false);
      expect(written.blockers.join('\n')).toMatch(/gate phase/);
      expect(written.blockers.join('\n')).toMatch(/recovery phase/);
      expect(await canBind(port)).toBe(true);
    },
    TIMEOUT_MS,
  );
});
