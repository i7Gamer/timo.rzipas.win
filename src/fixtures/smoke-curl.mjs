// Fake curl: synthesize HTTP status, headers and plausible body separately
// from the transport exit code. Never open a socket.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import language from '../../deploy/language.js';

const args = process.argv.slice(2);
const url = new URL(args.at(-1));
assert.equal(url.origin, 'https://smoke.invalid');
const path = url.pathname;
const option = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const headersIn = Object.fromEntries(
  args.flatMap((arg, i) =>
    arg === '-H' ? [args[i + 1].split(/:\s*/, 2)] : [],
  ),
);
const lang =
  /(?:^|;\s*)lang=(en|de)(?:;|$)/.exec(headersIn.Cookie)?.[1] ??
  language.accept({ headersIn });
const out = option('-o');
const ready = path === '/healthz' && out === '/dev/null';
const mode = process.env.SMOKE_MODE;
const journal = process.env.SMOKE_JOURNAL;
const attempt = ready ? readFileSync(journal, 'utf8').split('\n').length : 0;

const script = 'void 0;';
const hash = createHash('sha256').update(script).digest('base64');
const h = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "frame-ancestors 'none'",
  Server: 'nginx',
  'Cache-Control': 'no-cache',
  Vary: 'Cookie, Accept-Language',
};
let http = 200;
let transport = 0;
let body = `<html lang="${lang}"><head><link href="/_astro/a.css"><meta http-equiv="Content-Security-Policy" content="script-src sha256-${hash}"></head><body><script>${script}</script><section id="contribution" class="scroll-mt-24"></section></body></html>`;
switch (path) {
  case '/':
  case '/projects/spotify-stats-tracker/':
    break;
  case '/healthz':
    h['Cache-Control'] = 'no-store';
    body =
      lang === 'de'
        ? 'ok — ausgeliefert aus dem Wohnzimmer'
        : 'ok — served from the living room';
    break;
  case '/homelab/':
    body = `<span data-status-label>${lang === 'de' ? 'unbekannt' : 'unknown'}</span>`;
    break;
  case '/_astro/a.css':
    h['Cache-Control'] = 'public, max-age=31536000, immutable';
    delete h.Vary;
    body = 'a{}';
    break;
  case '/projects':
    http = 301;
    h.Location = '/projects/';
    break;
  default:
    http = 404;
    body = `<html lang="${lang}"><meta name="robots" content="noindex"></html>`;
}

if (ready) {
  if (mode === 'unavailable' || (mode === 'warming' && attempt === 1))
    http = 503;
  if (mode === 'redirect') http = 302;
  if (mode === 'warming' && attempt === 2) transport = 28;
} else if (
  (mode === 'partial-200' && path === '/') ||
  (mode === 'partial-404' && path === '/nope')
) {
  transport = 18;
}
if (
  args.some((arg) => arg === '--fail' || /^-[A-Za-z]*f/.test(arg)) &&
  http >= 400
) {
  transport ||= 22;
}
if (out && out !== '/dev/null') writeFileSync(out, body);
const headers = option('-D');
if (headers) {
  writeFileSync(
    headers,
    `HTTP/1.1 ${http} Fixture\r\n${Object.entries(h)
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join('')}\r\n`,
  );
}
if (option('-w')) process.stdout.write(String(http));
appendFileSync(
  journal,
  JSON.stringify({ path, ready, http, transport, args }) + '\n',
);
process.exitCode = transport;
