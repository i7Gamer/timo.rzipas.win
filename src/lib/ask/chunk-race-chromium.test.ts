// Real-Chromium checks for the lazy Ask chunk (gate G3). Runs only when
// ASK_RACE_URL points at a page served with ASK_WORK=index (or a build of it):
//
//   ASK_WORK=index pnpm exec astro dev --port 4391
//   ASK_RACE_URL=http://127.0.0.1:4391 pnpm exec vitest run chunk-race-chromium
//
// ASK_CHROMIUM_PATH selects an installed browser.
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_QUESTION } from './catalog';

const raceUrl = process.env.ASK_RACE_URL;
const LOCALES = ['en', 'de'] as const;
const CHUNK = /\/ask\/browser\.ts|\/_astro\/browser[^/]*\.js/;
const CHUNK_DELAY_MS = 1_500;
const SETTLE_MS = 5_000;
const TEST_TIMEOUT_MS = 45_000;
const FIELD_ERROR: Record<(typeof LOCALES)[number], RegExp> = {
  en: /500/,
  de: /500/,
};

let browser: Browser;
beforeAll(async () => {
  if (!raceUrl) return;
  browser = await chromium.launch({
    executablePath: process.env.ASK_CHROMIUM_PATH || undefined,
  });
});
afterAll(async () => {
  await browser?.close();
});

async function open(locale: string, javaScriptEnabled = true) {
  const origin = new URL(raceUrl!).origin;
  const context = await browser.newContext({
    baseURL: origin,
    javaScriptEnabled,
  });
  await context.addCookies([{ name: 'lang', value: locale, url: origin }]);
  const page = await context.newPage();
  await page.goto('/');
  return { context, page };
}

/** Opens the chat panel and the first static example by keyboard. */
async function openExample(page: Page) {
  const panel = page.locator('[data-ask-work]');
  await panel.locator('summary.ask-summary').first().click();
  const example = panel.locator('[data-ask-static-examples] details').first();
  await example.locator('summary').focus();
  await page.keyboard.press('Enter');
  const citation = example.locator('a').first();
  await citation.focus();
  return { panel, example, citation };
}

describe.skipIf(!raceUrl)('Chromium chunk race', () => {
  it.each(LOCALES)(
    '%s: a delayed chunk keeps an opened example and its focused citation',
    async (locale) => {
      const { context, page } = await open(locale);
      try {
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route(CHUNK, async (route: Route) => {
          await held;
          await route.continue();
        });
        const { panel, example, citation } = await openExample(page);
        const href = await citation.getAttribute('href');
        await page.waitForTimeout(CHUNK_DELAY_MS);
        release();
        const input = panel.locator('textarea');
        await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
        expect(
          await example.evaluate((node) => (node as HTMLDetailsElement).open),
        ).toBe(true);
        expect(
          await citation.evaluate((node) => node === document.activeElement),
        ).toBe(true);
        expect(await citation.isVisible()).toBe(true);
        await Promise.all([page.waitForURL(`**${href}`), citation.click()]);
      } finally {
        await context.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it.each(LOCALES)(
    '%s: a failed chunk leaves the static examples usable',
    async (locale) => {
      const { context, page } = await open(locale);
      try {
        await page.route(CHUNK, (route) => route.abort());
        const { example, citation } = await openExample(page);
        await page.waitForTimeout(CHUNK_DELAY_MS);
        expect(
          await example.evaluate((node) => (node as HTMLDetailsElement).open),
        ).toBe(true);
        expect(await citation.isVisible()).toBe(true);
        const href = await citation.getAttribute('href');
        await Promise.all([page.waitForURL(`**${href}`), citation.click()]);
      } finally {
        await context.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it.each(LOCALES)(
    '%s: without script the examples open and cite',
    async (locale) => {
      const { context, page } = await open(locale, false);
      try {
        const panel = page.locator('[data-ask-work]');
        await panel.locator('summary.ask-summary').first().click();
        const example = panel
          .locator('[data-ask-static-examples] details')
          .first();
        await example.locator('summary').click();
        expect(
          await example.evaluate((node) => (node as HTMLDetailsElement).open),
        ).toBe(true);
        expect(await example.locator('a').first().isVisible()).toBe(true);
      } finally {
        await context.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it.each(LOCALES)(
    '%s: 501 characters fail, an invalid edit keeps the error, 500 clears it',
    async (locale) => {
      const { context, page } = await open(locale);
      try {
        const panel = page.locator('[data-ask-work]');
        await panel.locator('summary.ask-summary').first().click();
        const input = panel.locator('textarea');
        await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
        const error = panel.locator('[data-ask-validation]');
        await input.fill('a'.repeat(MAX_QUESTION + 1));
        await input.press('Enter');
        await expect.poll(() => error.innerText()).toMatch(FIELD_ERROR[locale]);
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
