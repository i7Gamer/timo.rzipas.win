// Real-Chromium packaged smokes. Each block runs only when its URL is set, so
// the normal `pnpm test` skips them.
//
//   ASK_SMOKE_URL  the Ask stack with the gateway stopped (ask-smoke job)
//   ASK_OFF_URL    the normal image, where Ask is off (smoke job)
//
// ASK_CHROMIUM_PATH selects an installed browser instead of the downloaded
// Chromium (`pnpm exec playwright-core install chromium`).
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t } from '../../i18n';
import { factById, topics } from './catalog';

const askUrl = process.env.ASK_SMOKE_URL;
const offUrl = process.env.ASK_OFF_URL;
const GATEWAY_STOPPED = 503;
const NOT_FOUND = 404;
const TURN_TIMEOUT_MS = 15_000;
const DISCLOSURE_TIMEOUT_MS = 5_000;
const TEST_TIMEOUT_MS = 45_000;
const LOCALES = ['en', 'de'] as const;
const QUESTION = {
  en: 'Which project used Flask?',
  de: 'Welches Projekt nutzt Flask?',
};
const OFF_ROUTES = ['/api/ask', '/api/ask/health', '/ask-pets.txt'];

let browser: Browser;
beforeAll(async () => {
  if (!askUrl && !offUrl) return;
  browser = await chromium.launch({
    executablePath: process.env.ASK_CHROMIUM_PATH || undefined,
  });
});
afterAll(async () => {
  await browser?.close();
});

async function openPage(origin: string, locale: string) {
  const context = await browser.newContext({ baseURL: origin });
  await context.addCookies([{ name: 'lang', value: locale, url: origin }]);
  return { context, page: await context.newPage() };
}

describe.skipIf(!askUrl)('Chromium with the Ask gateway stopped', () => {
  it.each(LOCALES)(
    '%s says so and still answers the topics',
    async (locale) => {
      const origin = new URL(askUrl!).origin;
      const { context, page } = await openPage(origin, locale);
      try {
        const statuses: number[] = [];
        page.on('response', (response) => {
          if (new URL(response.url()).pathname === '/api/ask')
            statuses.push(response.status());
        });
        await page.goto('/');
        expect(await page.locator('html').getAttribute('lang')).toBe(locale);
        const panel = page.locator('[data-ask-work]');
        // The chat sits in a closed disclosure, as for a first-time visitor.
        const input = panel.locator('textarea');
        await panel.locator('summary.ask-summary').first().click();
        await expect
          .poll(() => input.isVisible(), { timeout: DISCLOSURE_TIMEOUT_MS })
          .toBe(true);
        await input.fill(QUESTION[locale]);
        await input.press('Enter');
        const reply = panel.locator('[data-ask-reply]').last();
        await expect
          .poll(() => reply.innerText(), { timeout: TURN_TIMEOUT_MS })
          .toBe(t(locale, 'ask.offline'));
        expect(statuses).toEqual([GATEWAY_STOPPED]);
        const [topic] = topics;
        await panel
          .getByRole('button', { name: topic.question[locale] })
          .click();
        await expect
          .poll(() => reply.innerText())
          .toContain(factById(topic.factIds[0])!.answer[locale]);
        expect(statuses).toHaveLength(1);
      } finally {
        await context.close();
      }
    },
    TEST_TIMEOUT_MS,
  );
});

describe.skipIf(!offUrl)('Chromium on the normal image keeps Ask off', () => {
  it.each(LOCALES)('%s has no Ask panel and no Ask routes', async (locale) => {
    const origin = new URL(offUrl!).origin;
    const { context, page } = await openPage(origin, locale);
    try {
      const response = await page.goto('/');
      expect(response?.status()).toBe(200);
      expect(await page.locator('html').getAttribute('lang')).toBe(locale);
      expect(await page.locator('[data-ask-work]').count()).toBe(0);
      for (const route of OFF_ROUTES)
        expect((await page.request.get(route)).status(), route).toBe(NOT_FOUND);
    } finally {
      await context.close();
    }
  });
});
