// Ties the evaluator image to one commit. The build context is exported from
// the commit's git objects (never from a working tree) together with a
// manifest of every file's SHA-256, and the image build refuses a context that
// does not match the manifest or a GIT_REVISION that is not the manifest's
// commit. At run time the evaluator checks the same manifest again, so its
// stamp is bound to the code it runs.
//
//   node tests/ask/eval-manifest.ts export <commit> <outDir>
//   node tests/ask/eval-manifest.ts verify <dir> <revision>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_FILE = '.eval-manifest.json';
/** What the evaluator image holds: these paths, from the commit, and nothing else. */
export const CONTEXT_ROOTS = [
  'package.json',
  'services/ask',
  'src',
  'tests/ask',
];
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
const FULL_SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REGULAR_MODES = new Set(['100644', '100755']);

export type Manifest = { commit: string; files: Record<string, string> };

const sha256 = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

export function buildManifest(
  commit: string,
  files: ReadonlyMap<string, Uint8Array>,
): Manifest {
  return {
    commit,
    files: Object.fromEntries(
      [...files]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([path, data]) => [path, sha256(data)]),
    ),
  };
}

/** Every difference between a manifest and the files actually present. */
export function verifyManifest(
  manifest: Manifest,
  files: ReadonlyMap<string, Uint8Array>,
) {
  const problems: string[] = [];
  for (const [path, hash] of Object.entries(manifest.files)) {
    const data = files.get(path);
    if (data === undefined) problems.push(`missing from the build: ${path}`);
    else if (sha256(data) !== hash)
      problems.push(`differs from the commit: ${path}`);
  }
  for (const path of files.keys())
    if (!(path in manifest.files)) problems.push(`not in the commit: ${path}`);
  return problems;
}

export function parseManifest(source: string): Manifest {
  const fail = (why: string) => new Error(`bad source manifest: ${why}`);
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw fail('not JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw fail('not an object');
  const { commit, files } = value as Record<string, unknown>;
  if (typeof commit !== 'string' || !FULL_SHA.test(commit))
    throw fail('the commit is not a full lowercase SHA');
  if (!files || typeof files !== 'object' || Array.isArray(files))
    throw fail('no files');
  for (const [path, hash] of Object.entries(files)) {
    if (path.startsWith('/') || path.split('/').includes('..'))
      throw fail(`unsafe path ${path}`);
    if (typeof hash !== 'string' || !SHA256.test(hash))
      throw fail(`no SHA-256 for ${path}`);
  }
  return { commit, files: files as Record<string, string> };
}

/** The files of the evaluator's inputs under `dir`, keyed by posix path. */
export function readContextFiles(dir: string) {
  const found = new Map<string, Uint8Array>();
  const walk = (path: string) => {
    const full = join(dir, path);
    if (!existsSync(full)) return;
    if (statSync(full).isDirectory())
      for (const entry of readdirSync(full)) walk(`${path}/${entry}`);
    else found.set(path, readFileSync(full));
  };
  for (const root of CONTEXT_ROOTS) walk(root);
  return found;
}

/**
 * Exports the evaluator's inputs of `commit` from the repository at `repo`,
 * reading git objects (not the working tree), and writes the manifest beside
 * them. Throws unless the commit exists and holds only regular files there.
 */
export function exportContext(commit: string, outDir: string, repo: string) {
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      maxBuffer: MAX_BLOB_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  let full: string;
  try {
    full = git(['rev-parse', '--verify', `${commit}^{commit}`])
      .toString()
      .trim();
  } catch {
    throw new Error(`${commit} is not a commit in ${repo}`);
  }
  const listing = git([
    'ls-tree',
    '-r',
    '-z',
    '--full-tree',
    full,
    '--',
    ...CONTEXT_ROOTS,
  ])
    .toString()
    .split('\0')
    .filter(Boolean);
  const exported = new Map<string, Uint8Array>();
  for (const line of listing) {
    const [meta, path] = line.split('\t') as [string, string];
    const [mode, , object] = meta.split(' ') as [string, string, string];
    if (!REGULAR_MODES.has(mode))
      throw new Error(
        `${path} is not a regular file in ${full} (mode ${mode})`,
      );
    exported.set(path, git(['cat-file', 'blob', object]));
  }
  if (!exported.size) throw new Error(`no files to export from ${full}`);
  for (const [path, data] of exported) {
    const target = join(outDir, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  const manifest = buildManifest(full, exported);
  writeFileSync(
    join(outDir, MANIFEST_FILE),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  return manifest;
}

/** Problems of the context at `dir` for an image stamped `revision`; none means bound. */
export function verifyContext(dir: string, revision: string) {
  const file = join(dir, MANIFEST_FILE);
  if (!existsSync(file)) return ['no source manifest in the build context'];
  let manifest: Manifest;
  try {
    manifest = parseManifest(readFileSync(file, 'utf8'));
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const problems = verifyManifest(manifest, readContextFiles(dir));
  if (manifest.commit !== revision)
    problems.unshift(
      `stamped with ${revision} but the manifest is for ${manifest.commit}`,
    );
  return problems;
}

/**
 * The manifest of the tree at `dir`, checked against its files: undefined when
 * there is none (a git checkout), else the commit it names (undefined if the
 * manifest is unreadable) and every problem found.
 */
export function checkManifestAt(dir: string) {
  const file = join(dir, MANIFEST_FILE);
  if (!existsSync(file)) return undefined;
  try {
    const manifest = parseManifest(readFileSync(file, 'utf8'));
    return {
      commit: manifest.commit as string | undefined,
      problems: verifyManifest(manifest, readContextFiles(dir)),
    };
  } catch (error) {
    return {
      commit: undefined,
      problems: [error instanceof Error ? error.message : String(error)],
    };
  }
}

if (import.meta.main) {
  const [command, first, second] = process.argv.slice(2);
  const here = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  if (command === 'export' && first && second) {
    const manifest = exportContext(first, second, here);
    console.log(manifest.commit);
  } else if (command === 'verify' && first && second) {
    const problems = verifyContext(first, second);
    if (problems.length) {
      console.error(problems.map((problem) => `- ${problem}`).join('\n'));
      process.exit(1);
    }
    console.log(`source manifest matches ${second}`);
  } else {
    console.error(
      'usage: eval-manifest.ts export <commit> <outDir> | verify <dir> <revision>',
    );
    process.exit(1);
  }
}
