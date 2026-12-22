// The chat in real Chromium: the lazy chunk, the keyboard, and turns with the
// gateway answering (stubbed) and stopped. Runs against the real per-locale
// build trees of an ASK_WORK=local build, with the locale chosen by cookie as
// nginx does, when one of these is set:
//
//   ASK_RACE_DIST  dist/ask-local; the test serves it itself (CI job)
//   ASK_RACE_URL   an already running locale-negotiating server
//
//   ASK_WORK=local pnpm build
//   ASK_RACE_DIST=dist/ask-local pnpm vitest run chat-chromium
//
// ASK_CHROMIUM_PATH selects an installed browser. Every case runs for both
// locales and for normal and reduced motion.
import {
  chromium,
  type Browser,
  type Locator,
  type Page,
  type Request,
  type Route,
} from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocaleServer } from '../../../scripts/locale-server.ts';
import { CV_DOWNLOADS } from '../../data/cv';
import { t, type Locale } from '../../i18n';
import { factById, MAX_QUESTION, topics } from './catalog';
import { corpusVersion } from './version';

const raceUrl = process.env.ASK_RACE_URL;
const raceDist = process.env.ASK_RACE_DIST;
const enabled = Boolean(raceUrl || raceDist);
const LOCALES: Locale[] = ['en', 'de'];
const MOTIONS = ['no-preference', 'reduce'] as const;
const CHUNK = /\/ask\/browser\.ts|\/_astro\/browser[^/]*\.js/;
const GATEWAY = '/api/ask';
const OK = 200;
const SETTLE_MS = 5_000;
const TEST_TIMEOUT_MS = 45_000;
/** Starting or closing Chromium on Windows can outlast the default 10 s hook limit under load. */
const BROWSER_HOOK_TIMEOUT_MS = 30_000;
const FIELD_ERROR: Record<Locale, RegExp> = {
  en: /^Enter a question of 1–500 characters\.$/,
  de: /^Gib eine Frage mit 1–500 Zeichen ein\.$/,
};
const FILE_REQUEST: Record<Locale, { question: string; files: Locale[] }> = {
  en: { question: 'Download the English CV', files: ['en', 'de'] },
  de: {
    question: 'Lade den deutschen Lebenslauf herunter',
    files: ['de', 'en'],
  },
};
const QUESTION: Record<Locale, string> = {
  en: 'Which project used Flask?',
  de: 'Welches Projekt nutzt Flask?',
};
const FACT = 'spotify-overview';
const SERVICE_UNAVAILABLE = 503;
const RETRY = '[data-ask-retry]';
const PANEL = '[data-ask-work]';

let browser: Browser;
let origin = '';
let stopServer: (() => Promise<void>) | undefined;
beforeAll(async () => {
  if (!enabled) return;
  if (raceUrl) origin = new URL(raceUrl).origin;
  else {
    const server = await startLocaleServer(raceDist!);
    origin = server.origin;
    stopServer = server.close;
  }
  browser = await chromium.launch({
    executablePath: process.env.ASK_CHROMIUM_PATH || undefined,
  });
}, BROWSER_HOOK_TIMEOUT_MS);
afterAll(async () => {
  await browser?.close();
  await stopServer?.();
}, BROWSER_HOOK_TIMEOUT_MS);

async function open(
  locale: Locale,
  motion: (typeof MOTIONS)[number],
  javaScriptEnabled = true,
) {
  const context = await browser.newContext({
    baseURL: origin,
    javaScriptEnabled,
    reducedMotion: motion,
  });
  await context.addCookies([{ name: 'lang', value: locale, url: origin }]);
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('request', (request: Request) => requests.push(request.url()));
  await page.goto('/');
  return { context, page, requests };
}

const isOpen = (node: Locator) =>
  node.evaluate((element) => (element as HTMLDetailsElement).open);
const isFocused = (node: Locator) =>
  node.evaluate((element) => element === document.activeElement);

/** Moves focus to `node` and returns once it really holds it. */
async function focusWhenReady(node: Locator) {
  await expect
    .poll(
      async () => {
        await node.focus();
        return isFocused(node);
      },
      { timeout: SETTLE_MS },
    )
    .toBe(true);
}

/** Opens the chat panel and the first static example by keyboard. */
async function openExample(page: Page) {
  const panel = page.locator(PANEL);
  await panel.locator('summary.ask-summary').first().click();
  const example = panel.locator('[data-ask-static-examples] details').first();
  await focusWhenReady(example.locator('summary'));
  await page.keyboard.press('Enter');
  await expect.poll(() => isOpen(example), { timeout: SETTLE_MS }).toBe(true);
  const citation = example.locator('a').first();
  await focusWhenReady(citation);
  return { panel, example, citation };
}

describe.skipIf(!enabled).each(MOTIONS)(
  'Chromium chat (%s motion)',
  (motion) => {
    describe.each(LOCALES)('%s', (locale) => {
      it(
        'serves this locale: document language, localized text, real downloads',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            expect(await page.locator('html').getAttribute('lang')).toBe(
              locale,
            );
            expect(
              await page.locator('#ask-work-title').first().innerText(),
            ).toBe(t(locale, 'ask.title'));
            expect(
              (await page.locator(`${PANEL} [data-ask-body]`).textContent()) ??
                '',
            ).toContain(t(locale, 'ask.privacy'));
            const hrefs = await page
              .locator('a[download]')
              .evaluateAll((links) =>
                links.map((link) => link.getAttribute('href')),
              );
            expect(hrefs).toEqual([CV_DOWNLOADS[locale]]);
            for (const href of hrefs) {
              const response = await page.request.get(href!);
              expect(response.status()).toBe(OK);
              expect(response.headers()['content-type']).toBe(
                'application/pdf',
              );
            }
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'loads the chunk on the first open and answers a file request locally',
        async () => {
          const { context, page, requests } = await open(locale, motion);
          try {
            const chunk = page.waitForRequest(CHUNK, { timeout: SETTLE_MS });
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            expect(CHUNK.test((await chunk).url())).toBe(true);
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            const { question, files } = FILE_REQUEST[locale];
            await input.fill(question);
            await input.press('Enter');
            const downloads = panel.locator('[data-ask-result] a[download]');
            await downloads.first().waitFor({ timeout: SETTLE_MS });
            expect(
              await downloads.evaluateAll((links) =>
                links.map((link) => link.getAttribute('href')),
              ),
            ).toEqual(files.map((file) => CV_DOWNLOADS[file]));
            expect(
              requests.filter((url) => new URL(url).pathname === GATEWAY),
            ).toEqual([]);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a stopped gateway keeps the question, the topics and a working retry',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            let running = false;
            await page.route(`**${GATEWAY}`, (route) =>
              running
                ? route.fulfill({
                    json: { status: 'answer', factIds: [FACT], corpusVersion },
                  })
                : route.fulfill({ status: SERVICE_UNAVAILABLE, body: '' }),
            );
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            await input.fill(QUESTION[locale]);
            await input.press('Enter');
            const retry = panel.locator(RETRY);
            await retry.waitFor({ timeout: SETTLE_MS });
            const lastReply = panel.locator('[data-ask-reply]').last();
            expect(await lastReply.innerText()).toBe(t(locale, 'ask.offline'));
            expect(await input.inputValue()).toBe(QUESTION[locale]);

            running = true;
            await retry.click();
            await expect
              .poll(() => lastReply.innerText(), { timeout: SETTLE_MS })
              .toContain(factById(FACT)!.answer[locale]);
            expect(await panel.locator(RETRY).count()).toBe(0);
            expect(await isFocused(input)).toBe(true);
            expect(await input.inputValue()).toBe('');

            running = false;
            await panel.locator('[data-ask-reset]').click();
            expect(await panel.locator('[data-ask-reply]').count()).toBe(0);
            const [topic] = topics;
            await panel
              .getByRole('button', { name: topic.question[locale] })
              .click();
            await expect
              .poll(() => lastReply.innerText(), { timeout: SETTLE_MS })
              .toContain(factById(topic.factIds[0])!.answer[locale]);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a delayed chunk keeps an opened example and its focused citation',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            let release: () => void = () => {};
            const held = new Promise<void>((resolve) => (release = resolve));
            const requested = new Promise<void>((resolve) =>
              page.route(CHUNK, async (route: Route) => {
                resolve();
                await held;
                await route.continue();
              }),
            );
            const { panel, example, citation } = await openExample(page);
            const href = await citation.getAttribute('href');
            // The chunk is asked for and still pending while the example is open.
            await requested;
            expect(await isOpen(example)).toBe(true);
            expect(await isFocused(citation)).toBe(true);
            release();
            await panel
              .locator('textarea')
              .waitFor({ state: 'visible', timeout: SETTLE_MS });
            expect(await isOpen(example)).toBe(true);
            expect(await isFocused(citation)).toBe(true);
            expect(await citation.isVisible()).toBe(true);
            await Promise.all([page.waitForURL(`**${href}`), citation.click()]);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a failed chunk leaves the static examples usable',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            const failed = page.waitForEvent('requestfailed', {
              predicate: (request) => CHUNK.test(request.url()),
              timeout: SETTLE_MS,
            });
            await page.route(CHUNK, (route) => route.abort());
            const { example, citation } = await openExample(page);
            await failed;
            expect(await isOpen(example)).toBe(true);
            expect(await citation.isVisible()).toBe(true);
            const href = await citation.getAttribute('href');
            await Promise.all([page.waitForURL(`**${href}`), citation.click()]);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'without script the examples open and cite',
        async () => {
          const { context, page } = await open(locale, motion, false);
          try {
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const example = panel
              .locator('[data-ask-static-examples] details')
              .first();
            await example.locator('summary').click();
            expect(await isOpen(example)).toBe(true);
            expect(await example.locator('a').first().isVisible()).toBe(true);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'Tab right after opening enters the panel, with the chunk still loading',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            await page.route(CHUNK, () => new Promise<void>(() => {}));
            await page.locator(`${PANEL} summary.ask-summary`).first().click();
            await page.keyboard.press('Tab');
            expect(
              await page
                .locator(PANEL)
                .evaluate((panel) => panel.contains(document.activeElement)),
            ).toBe(true);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'Tab right after opening enters the panel once the chunk has loaded',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            await page.locator(`${PANEL} summary.ask-summary`).first().click();
            await page.keyboard.press('Tab');
            expect(
              await page
                .locator(PANEL)
                .evaluate((panel) => panel.contains(document.activeElement)),
            ).toBe(true);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        '501 characters fail, an invalid edit keeps the error, 500 clears it',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            const error = panel.locator('[data-ask-validation]');
            await input.fill('a'.repeat(MAX_QUESTION + 1));
            await input.press('Enter');
            await expect
              .poll(async () => (await error.innerText()).trim())
              .toMatch(FIELD_ERROR[locale]);
            const message = await error.innerText();
            expect(await input.getAttribute('aria-invalid')).toBe('true');
            await input.fill('a'.repeat(MAX_QUESTION + 2));
            expect(await error.innerText()).toBe(message);
            expect(await input.getAttribute('aria-invalid')).toBe('true');
            await input.fill('a'.repeat(MAX_QUESTION));
            expect((await error.innerText()).trim()).toBe('');
            expect(await input.getAttribute('aria-invalid')).toBeNull();
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );
    });
  },
);
