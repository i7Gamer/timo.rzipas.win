// Checks a running stack through nginx:
//
//   node services/ask/smoke.ts [origin] [--no-model | --gateway-offline]
//
// Without a flag the model has to answer. --no-model expects the gateway up and
// the model missing (CI has no weights), --gateway-offline the gateway stopped.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Locale } from '../../src/i18n';
import { CLIENT_TIMEOUT, validateResult } from '../../src/lib/ask/catalog.ts';
import { corpusVersion } from '../../src/lib/ask/version.ts';

const args = process.argv.slice(2);
const origin = new URL(
  args.find((arg) => !arg.startsWith('--')) ?? 'http://127.0.0.1:18093',
).origin;
const noModel = args.includes('--no-model');
const gatewayOffline = args.includes('--gateway-offline');
const STARTUP_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 500;
/** Start of `ask.privacy` in src/i18n/ui.ts. */
const PRIVACY_NOTE_START = {
  en: 'Your question and the last few before it are sent',
  de: 'Deine Frage und die letzten Fragen davor werden',
};
const LOCALES: readonly Locale[] = ['en', 'de'];
const QUESTIONS: readonly [Locale, string, string[]][] = [
  ['en', 'Which project used Flask?', ['spotify-overview']],
  ['de', 'Welches Projekt nutzt Flask?', ['spotify-overview']],
  ['en', 'Who won the 2002 World Cup?', []],
];

function request(path: string, options?: RequestInit) {
  return fetch(new URL(path, origin), {
    ...options,
    redirect: 'manual',
    signal: AbortSignal.timeout(CLIENT_TIMEOUT),
  });
}

function ask(question: string, locale: Locale, requestOrigin = origin) {
  return request('/api/ask', {
    method: 'POST',
    headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, locale }),
  });
}

if (!gatewayOffline) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  for (;;) {
    const response = await request('/api/ask').catch(() => undefined);
    if (response?.status === 405) break;
    assert.ok(Date.now() < deadline, 'Ask gateway did not start through nginx');
    await delay(POLL_INTERVAL_MS);
  }
}

assert.equal((await request('/healthz')).status, 200);
for (const locale of LOCALES) {
  const response = await request('/', {
    headers: { Cookie: 'lang=' + locale },
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, new RegExp(`<html lang="${locale}"`));
  assert.match(html, /data-ask-work/);
  assert.match(
    html,
    new RegExp(`id="ask-work-privacy"[^>]*>\\s*${PRIVACY_NOTE_START[locale]}`),
    'the page must say where questions are sent',
  );
}
// The chat cites this file; the model runtime and /health stay internal.
assert.equal((await request('/ask-pets.txt')).status, 200);
for (const path of ['/api/tags', '/api/ask/', '/api/ask/health'])
  assert.equal((await request(path)).status, 404, path);

if (!gatewayOffline)
  assert.equal(
    (await ask(QUESTIONS[0][1], 'en', 'https://example.org')).status,
    403,
  );
for (const [locale, question, expected] of QUESTIONS) {
  const started = performance.now();
  const response = await ask(question, locale);
  const ms = Math.round(performance.now() - started);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  console.log(`${response.status} in ${ms} ms: ${question}`);
  if (noModel || gatewayOffline) {
    assert.equal(response.status, 503, question);
    continue;
  }
  assert.equal(response.status, 200, question);
  const result = validateResult(await response.json(), corpusVersion);
  assert.ok(result, 'the gateway must use the same facts as this checkout');
  if (expected.length)
    for (const id of expected) assert.ok(result.factIds.includes(id), question);
  else assert.equal(result.status, 'unknown', question);
}
console.log('Ask smoke test passed');
