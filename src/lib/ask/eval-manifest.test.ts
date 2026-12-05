// The evaluator image is built from an exported commit whose manifest names
// every file by hash, so the score is for that commit's code and nothing else.
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildManifest,
  checkManifestAt,
  exportContext,
  MANIFEST_FILE,
  parseManifest,
  readContextFiles,
  verifyContext,
  verifyManifest,
} from '../../../tests/ask/eval-manifest';

const FULL_SHA = /^[0-9a-f]{40}$/;
const text = (value: string) => new TextEncoder().encode(value);
const files = () =>
  new Map([
    ['package.json', text('{}')],
    ['src/a.ts', text('export const a = 1;')],
    ['tests/ask/b.ts', text('export const b = 2;')],
  ]);
const SHA = 'a'.repeat(40);

describe('buildManifest and verifyManifest', () => {
  it('accepts the very files it was built from', () => {
    const manifest = buildManifest(SHA, files());
    expect(manifest.commit).toBe(SHA);
    expect(Object.keys(manifest.files).sort()).toEqual([
      'package.json',
      'src/a.ts',
      'tests/ask/b.ts',
    ]);
    expect(verifyManifest(manifest, files())).toEqual([]);
  });

  it('names a changed file', () => {
    const changed = files().set('src/a.ts', text('export const a = 9;'));
    expect(verifyManifest(buildManifest(SHA, files()), changed)).toEqual([
      'differs from the commit: src/a.ts',
    ]);
  });

  it('names a missing file', () => {
    const fewer = files();
    fewer.delete('tests/ask/b.ts');
    expect(verifyManifest(buildManifest(SHA, files()), fewer)).toEqual([
      'missing from the build: tests/ask/b.ts',
    ]);
  });

  it('names an extra file the commit does not have', () => {
    const more = files().set('src/extra.ts', text('x'));
    expect(verifyManifest(buildManifest(SHA, files()), more)).toEqual([
      'not in the commit: src/extra.ts',
    ]);
  });
});

describe('parseManifest', () => {
  it('reads what buildManifest wrote', () => {
    const manifest = buildManifest(SHA, files());
    expect(parseManifest(JSON.stringify(manifest))).toEqual(manifest);
  });

  it.each([
    ['not JSON', 'nope'],
    ['not an object', '[]'],
    ['no commit', JSON.stringify({ files: {} })],
    ['a short commit', JSON.stringify({ commit: 'abc', files: {} })],
    ['no files', JSON.stringify({ commit: SHA })],
    ['a non-hash entry', JSON.stringify({ commit: SHA, files: { a: 'x' } })],
    ['an absolute path', JSON.stringify({ commit: SHA, files: { '/a': 'b' } })],
    ['a parent path', JSON.stringify({ commit: SHA, files: { '../a': 'b' } })],
  ])('refuses %s', (_name, value) => {
    expect(() => parseManifest(value)).toThrow(/manifest/);
  });
});

describe('with a real git repository', () => {
  let root: string;
  let out: string;
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, encoding: 'utf8' },
    ).trim();
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'eval-src-'));
    out = mkdtempSync(join(tmpdir(), 'eval-out-'));
    git('init', '-q');
    put('package.json', '{}');
    put('services/ask/x.ts', 'export const x = 1;');
    put('src/lib/y.ts', 'export const y = 2;');
    put('tests/ask/z.ts', 'export const z = 3;');
    put('README.md', 'outside the evaluator inputs');
    put('docs/other.txt', 'outside too');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  });

  it('exports the commit, its inputs only, with a manifest of the full SHA', () => {
    const manifest = exportContext('HEAD', out, root);
    expect(manifest.commit).toMatch(FULL_SHA);
    expect(manifest.commit).toBe(git('rev-parse', 'HEAD'));
    expect(Object.keys(manifest.files).sort()).toEqual([
      'package.json',
      'services/ask/x.ts',
      'src/lib/y.ts',
      'tests/ask/z.ts',
    ]);
    expect(readFileSync(join(out, 'src/lib/y.ts'), 'utf8')).toBe(
      'export const y = 2;',
    );
    expect(readContextFiles(out).has('README.md')).toBe(false);
    expect(verifyContext(out, manifest.commit)).toEqual([]);
  });

  it('exports the committed content, not the working tree', () => {
    put('src/lib/y.ts', 'export const y = 999;');
    put('src/lib/untracked.ts', 'export const u = 1;');
    exportContext('HEAD', out, root);
    expect(readFileSync(join(out, 'src/lib/y.ts'), 'utf8')).toBe(
      'export const y = 2;',
    );
    expect(readContextFiles(out).has('src/lib/untracked.ts')).toBe(false);
  });

  it('refuses a commit git does not know', () => {
    expect(() => exportContext('0'.repeat(40), out, root)).toThrow(
      /not a commit/,
    );
  });

  it('refuses a repository without any evaluator input', () => {
    const empty = mkdtempSync(join(tmpdir(), 'eval-empty-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: empty });
      writeFileSync(join(empty, 'a.txt'), 'a');
      execFileSync('git', ['add', '-A'], { cwd: empty });
      execFileSync(
        'git',
        [
          '-c',
          'user.name=T',
          '-c',
          'user.email=t@example.com',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-q',
          '-m',
          'x',
        ],
        { cwd: empty },
      );
      expect(() => exportContext('HEAD', out, empty)).toThrow(/no files/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('refuses a symbolic link among the inputs', () => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: root,
      input: 'package.json',
      encoding: 'utf8',
    }).trim();
    git('update-index', '--add', '--cacheinfo', `120000,${blob},src/link.ts`);
    git('commit', '-q', '-m', 'link');
    expect(() => exportContext('HEAD', out, root)).toThrow(/regular file/);
  });

  it('catches a live checkout built in place of the export', () => {
    const manifest = exportContext('HEAD', out, root);
    writeFileSync(join(out, 'src/lib/y.ts'), 'export const y = 3;');
    expect(verifyContext(out, manifest.commit)).toEqual([
      'differs from the commit: src/lib/y.ts',
    ]);
  });

  it('refuses a stamp that is not the manifest commit', () => {
    exportContext('HEAD', out, root);
    expect(verifyContext(out, 'b'.repeat(40))).toEqual([
      expect.stringMatching(
        /stamped with b+ but the manifest is for [0-9a-f]{40}/,
      ),
    ]);
  });

  it('refuses a context without a manifest', () => {
    exportContext('HEAD', out, root);
    rmSync(join(out, MANIFEST_FILE));
    expect(verifyContext(out, SHA)).toEqual([
      expect.stringMatching(/no source manifest/),
    ]);
  });
});

describe('checkManifestAt', () => {
  it('is undefined for a tree that has no manifest (a git checkout)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-none-'));
    try {
      expect(checkManifestAt(dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives the manifest commit and no problems for an intact export', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-ok-'));
    try {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src/a.ts'), 'a');
      writeFileSync(join(dir, 'package.json'), '{}');
      const manifest = buildManifest(SHA, readContextFiles(dir));
      writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(manifest));
      expect(checkManifestAt(dir)).toEqual({ commit: SHA, problems: [] });
      writeFileSync(join(dir, 'src/a.ts'), 'changed');
      expect(checkManifestAt(dir)).toEqual({
        commit: SHA,
        problems: ['differs from the commit: src/a.ts'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports an unreadable manifest as a problem without a commit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-bad-'));
    try {
      writeFileSync(join(dir, MANIFEST_FILE), 'garbage');
      const result = checkManifestAt(dir);
      expect(result?.commit).toBeUndefined();
      expect(result?.problems).toEqual([expect.stringMatching(/manifest/)]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
