// Static server for the real per-locale build trees (dist/<mode>/<locale>),
// choosing the tree from the `lang` cookie the way nginx does in production.
// Used by the browser CI gate; not part of the image.
//
//   node scripts/locale-server.ts dist/ask-index 4391
import { readFile, stat } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import locales from '../src/i18n/locales.json' with { type: 'json' };

const LOOPBACK = '127.0.0.1';
const OK = 200;
const NOT_FOUND = 404;
const INDEX_FILE = 'index.html';
const DEFAULT_LOCALE = locales[0];
const LANG_COOKIE = /(?:^|;\s*)lang=([a-z-]+)/;
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

/** The locale a request asks for; an unknown or missing cookie is the default. */
export function localeOf(cookieHeader: string | undefined) {
  const wanted = LANG_COOKIE.exec(cookieHeader ?? '')?.[1];
  return locales.find((locale) => locale === wanted) ?? DEFAULT_LOCALE;
}

/**
 * File for a URL path under `base`. A rooted path is normalized before it is
 * joined, so "/../" cannot climb out of `base`; it is clamped to its top.
 */
export function resolveInside(base: string, urlPath: string) {
  return join(resolve(base), normalize(decodeURIComponent(urlPath)));
}

async function fileFor(base: string, urlPath: string) {
  const target = resolveInside(base, urlPath);
  for (const candidate of [target, join(target, INDEX_FILE)]) {
    const info = await stat(candidate).catch(() => undefined);
    if (info?.isFile()) return candidate;
  }
  return undefined;
}

async function handle(
  root: string,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const locale = localeOf(request.headers.cookie);
  const urlPath = new URL(request.url ?? '/', `http://${LOOPBACK}`).pathname;
  const file = await fileFor(join(root, locale), urlPath).catch(
    () => undefined,
  );
  if (!file) {
    response.writeHead(NOT_FOUND).end('not found');
    return;
  }
  response.writeHead(OK, {
    'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
    // The same URL serves a different tree per cookie.
    Vary: 'Cookie',
  });
  response.end(await readFile(file));
}

/** Serves `root`/<locale> trees; port 0 picks a free one. */
export function startLocaleServer(root: string, port = 0) {
  const server: Server = createServer((request, response) => {
    handle(root, request, response).catch(() => {
      if (!response.headersSent) response.writeHead(NOT_FOUND);
      response.end();
    });
  });
  return new Promise<{ origin: string; close: () => Promise<void> }>(
    (resolveStart, reject) => {
      server.once('error', reject);
      server.listen(port, LOOPBACK, () =>
        resolveStart({
          origin: `http://${LOOPBACK}:${(server.address() as AddressInfo).port}`,
          close: () =>
            new Promise<void>((done) => {
              server.closeAllConnections();
              server.close(() => done());
            }),
        }),
      );
    },
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [root = 'dist/ask-index', port = '0'] = process.argv.slice(2);
  const { origin } = await startLocaleServer(root, Number(port));
  console.log(`locale server ${origin} (${root})`);
}
