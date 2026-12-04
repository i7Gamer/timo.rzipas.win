// Real-Chromium gate for the lazy Ask chunk and the open animation (G3), run
// against the real per-locale build trees of an ASK_WORK=index build, with the
// locale chosen by cookie as nginx does. Runs when one of these is set:
//
//   ASK_RACE_DIST  dist/ask-index; the test serves it itself (CI job)
//   ASK_RACE_URL   an already running locale-negotiating server
//
//   ASK_WORK=index pnpm build
//   ASK_RACE_DIST=dist/ask-index pnpm vitest run chunk-race-chromium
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
import { MAX_QUESTION } from './catalog';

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
/**
 * Any turn that mentions the CV offers BOTH files, the named edition (else the
 * page's) first, as links only. A content question is still answered by the
 * reviewed fact; file-only turns make no gateway request.
 */
const INTENT_PHRASES: Record<
  Locale,
  { question: string; files: Locale[]; answer?: string }[]
> = {
  en: [
    { question: 'Can I have your CV as a PDF?', files: ['en', 'de'] },
    { question: 'Send me the CV in German', files: ['de', 'en'] },
    {
      question: 'Which languages are listed on Timo’s CV?',
      files: ['en', 'de'],
      answer: 'C1 (Cambridge CAE)',
    },
    {
      question: 'Give me the German CV and tell me which languages are in it',
      files: ['de', 'en'],
      answer: 'C1 (Cambridge CAE)',
    },
  ],
  de: [
    {
      question: 'Kann ich deinen Lebenslauf als PDF haben?',
      files: ['de', 'en'],
    },
    { question: 'Schick mir den Lebenslauf auf Englisch', files: ['en', 'de'] },
    {
      question: 'Welche Sprachen stehen im Lebenslauf?',
      files: ['de', 'en'],
      answer: 'Niveau C1 (Cambridge CAE)',
    },
    {
      question:
        'Gib mir den deutschen Lebenslauf und sag mir, welche Sprachen darin stehen',
      files: ['de', 'en'],
      answer: 'Niveau C1 (Cambridge CAE)',
    },
  ],
};
/** The CV inventory and an unavailable edition: both files, no gateway. */
const CV_ANSWERS: Record<
  Locale,
  { question: string; contains: RegExp; files: Locale[] }[]
> = {
  en: [
    {
      question: 'Which projects are listed on your CV?',
      contains: /SpotifyTracker/,
      files: ['en', 'de'],
    },
    {
      question: 'Send me the CV in Swedish',
      contains: /English and German only/,
      files: ['en', 'de'],
    },
  ],
  de: [
    {
      question: 'Welche Projekte stehen in deinem Lebenslauf?',
      contains: /SpotifyTracker/,
      files: ['de', 'en'],
    },
    {
      question: 'Schick mir den Lebenslauf auf Schwedisch',
      contains: /nur auf Englisch und Deutsch/,
      files: ['de', 'en'],
    },
  ],
};
const HOSTING_QUESTION: Record<Locale, string> = {
  en: 'How is this website hosted?',
  de: 'Wie wird diese Website gehostet?',
};
const VAGUE_QUESTION: Record<Locale, string> = {
  en: 'When was it built?',
  de: 'Wann war das?',
};
/** V1: a follow-up without an event of its own stays on the subject. */
const VAGUE_FOLLOW_UPS: Record<Locale, string[]> = {
  en: ['Was that in 2014?', 'When was that finished?', 'When was the project?'],
  de: ['War das 2014?', 'Wann entstand das?', 'Wann war das Projekt?'],
};
const OTHER_SUBJECTS = /Carini|SharePoint|PM Austria/;
/** V2: the first entry of the CV list, picked by its position. */
const FIRST_OF_LIST: Record<Locale, string> = {
  en: 'Tell me about the first one',
  de: 'Erzähl mir vom ersten',
};
/** V3: no wording excludes a file and an unknown edition still gets both. */
const EDITION_TURNS: Record<Locale, { turns: string[]; files: Locale[] }[]> = {
  en: [
    { turns: ['Send me the Basque CV'], files: ['en', 'de'] },
    {
      turns: ["I don't want the German CV, but please send me the English CV"],
      files: ['de', 'en'],
    },
  ],
  de: [
    { turns: ['Schick mir den baskischen Lebenslauf'], files: ['de', 'en'] },
    {
      turns: [
        'Ich möchte nicht den deutschen Lebenslauf, aber schick mir bitte den englischen',
      ],
      files: ['de', 'en'],
    },
  ],
};
/** G1: an ordinal inside a longer question never picks a list entry. */
const ORDINAL_INSIDE: Record<Locale, string> = {
  en: 'Which project did he build first?',
  de: 'Welches Projekt hat er zuerst gebaut?',
};
/** G1: a plain question in the other language than the page is answered in its own. */
const OTHER_LANGUAGE_QUESTION: Record<
  Locale,
  { question: string; reply: RegExp }
> = {
  en: { question: 'Erkläre das Homelab', reply: /Homelab|Server|Proxmox/i },
  de: { question: 'Explain the homelab', reply: /homelab|server|proxmox/i },
};
const TYPED_QUESTION = HOSTING_QUESTION;
const WAITING = /(?:…|\.\.\.)$/;
const SERVICE_UNAVAILABLE = 503;
const INDEX_FILE = /\/ask-content-[a-z]+\.json/;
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
  'Chromium chunk race (%s motion)',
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
            ).toContain(t(locale, 'ask.privacy.index'));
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

      it.each(INTENT_PHRASES[locale])(
        'document intent in the real browser: $question',
        async ({ question, files, answer }) => {
          const { context, page, requests } = await open(locale, motion);
          try {
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            await input.fill(question);
            await input.press('Enter');
            const reply = panel.locator('[data-ask-reply]').last();
            await reply.waitFor({ timeout: SETTLE_MS });
            if (answer)
              await expect
                .poll(() => reply.innerText(), { timeout: SETTLE_MS })
                .toContain(answer);
            else
              await panel
                .locator('[data-ask-result] a[download]')
                .first()
                .waitFor({ timeout: SETTLE_MS });
            expect(
              await reply
                .locator('a[download]')
                .evaluateAll((links) =>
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

      it.each(CV_ANSWERS[locale])(
        'CV answer without the gateway: $question',
        async ({ question, contains, files }) => {
          const { context, page, requests } = await open(locale, motion);
          try {
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            await input.fill(question);
            await input.press('Enter');
            const reply = panel.locator('[data-ask-reply]').last();
            await reply.waitFor({ timeout: SETTLE_MS });
            await expect
              .poll(() => reply.innerText(), { timeout: SETTLE_MS })
              .toMatch(contains);
            expect(
              await reply
                .locator('a[download]')
                .evaluateAll((links) =>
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
        'a context-free "when" question cites no site page',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            await page.route(`**${GATEWAY}`, (route) =>
              route.fulfill({ status: SERVICE_UNAVAILABLE, body: '' }),
            );
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            await input.fill(VAGUE_QUESTION[locale]);
            await input.press('Enter');
            const reply = panel.locator('[data-ask-reply]').last();
            await reply.waitFor({ timeout: SETTLE_MS });
            expect(await reply.locator('a[href]').count()).toBe(0);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      /** Asks each question in turn, offline of the gateway; returns the last reply. */
      async function converse(questions: string[]) {
        const { context, page, requests } = await open(locale, motion);
        await page.route(`**${GATEWAY}`, (route) =>
          route.fulfill({ status: SERVICE_UNAVAILABLE, body: '' }),
        );
        const panel = page.locator(PANEL);
        await panel.locator('summary.ask-summary').first().click();
        const input = panel.locator('textarea');
        await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
        for (const [turn, question] of questions.entries()) {
          await input.fill(question);
          await input.press('Enter');
          await expect
            .poll(() => panel.locator('[data-ask-reply]').count(), {
              timeout: SETTLE_MS,
            })
            .toBe(turn + 1);
          // The wait text ends in an ellipsis; an answer does not.
          await expect
            .poll(
              async () =>
                WAITING.test(
                  await panel.locator('[data-ask-reply]').last().innerText(),
                ),
              { timeout: SETTLE_MS },
            )
            .toBe(false);
        }
        const reply = panel.locator('[data-ask-reply]').last();
        return {
          context,
          requests,
          lang: await reply.getAttribute('lang'),
          text: await reply.innerText(),
          hrefs: await reply
            .locator('a[href]')
            .evaluateAll((links) =>
              links.map((link) => link.getAttribute('href') ?? ''),
            ),
        };
      }

      it.each(VAGUE_FOLLOW_UPS[locale])(
        'V1 after the hosting question, "%s" stays on the website',
        async (followUp) => {
          const result = await converse([HOSTING_QUESTION[locale], followUp]);
          try {
            expect(result.text).not.toMatch(OTHER_SUBJECTS);
            expect(result.hrefs.join(' ')).not.toMatch(/carini|sharepoint/i);
          } finally {
            await result.context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'G1 an ordinal inside a longer question does not pick a project',
        async () => {
          const result = await converse([
            CV_ANSWERS[locale][0].question,
            ORDINAL_INSIDE[locale],
          ]);
          try {
            expect(result.text).not.toMatch(
              /Tell me about Hearthcoil|Erzähl mir von Hearthcoil/,
            );
          } finally {
            await result.context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'G1 a plain question in the other language is answered in that language',
        async () => {
          const { question, reply } = OTHER_LANGUAGE_QUESTION[locale];
          const result = await converse([question]);
          try {
            expect(result.text).toMatch(reply);
            expect(result.lang).toBe(locale === 'en' ? 'de' : 'en');
          } finally {
            await result.context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'G1 a failed content index keeps the typed question and Retry re-asks it',
        async () => {
          const { context, page } = await open(locale, motion);
          try {
            let status = SERVICE_UNAVAILABLE;
            await page.route(INDEX_FILE, (route) =>
              status === OK
                ? route.continue()
                : route.fulfill({ status, body: '' }),
            );
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            await input.fill(TYPED_QUESTION[locale]);
            await input.press('Enter');
            await panel.locator(RETRY).waitFor({ timeout: SETTLE_MS });
            expect(await input.inputValue()).toBe(TYPED_QUESTION[locale]);
            status = OK;
            await panel.locator(RETRY).click();
            await expect
              .poll(
                () => panel.locator('[data-ask-reply]').last().innerText(),
                { timeout: SETTLE_MS },
              )
              .not.toMatch(/^$/);
            await expect
              .poll(() => panel.locator(RETRY).count(), { timeout: SETTLE_MS })
              .toBe(0);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'V2 "the first one" after the CV project list is Hearthcoil',
        async () => {
          const result = await converse([
            CV_ANSWERS[locale][0].question,
            FIRST_OF_LIST[locale],
          ]);
          try {
            expect(result.text).toMatch(/Hearthcoil/);
            expect(result.text).not.toMatch(OTHER_SUBJECTS);
            expect(result.text).not.toMatch(/HTL|Matura/);
          } finally {
            await result.context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it.each(EDITION_TURNS[locale])(
        'V3 both files, no exclusion: $turns',
        async ({ turns, files }) => {
          const result = await converse(turns);
          try {
            expect(
              result.hrefs.filter((href) => href.endsWith('.pdf')),
            ).toEqual(files.map((file) => CV_DOWNLOADS[file]));
            expect(
              result.requests.filter(
                (url) => new URL(url).pathname === GATEWAY,
              ),
            ).toEqual([]);
          } finally {
            await result.context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );

      it(
        'a failed content index offers Retry; New chat takes it away',
        async () => {
          const { context, page, requests } = await open(locale, motion);
          try {
            let status = SERVICE_UNAVAILABLE;
            await page.route(INDEX_FILE, (route) =>
              status === OK
                ? route.continue()
                : route.fulfill({ status, body: '' }),
            );
            const indexRequests = () =>
              requests.filter((url) => INDEX_FILE.test(url)).length;
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            await input.fill(HOSTING_QUESTION[locale]);
            await input.press('Enter');
            const retry = panel.locator(RETRY);
            await retry.waitFor({ timeout: SETTLE_MS });
            const before = indexRequests();
            await panel.locator('[data-ask-reset]').click();
            expect(await panel.locator(RETRY).count()).toBe(0);
            status = OK;
            await input.fill(CV_ANSWERS[locale][0].question);
            await input.press('Enter');
            await expect
              .poll(
                () => panel.locator('[data-ask-reply]').last().innerText(),
                { timeout: SETTLE_MS },
              )
              .toMatch(CV_ANSWERS[locale][0].contains);
            expect(await panel.locator(RETRY).count()).toBe(0);
            expect(indexRequests()).toBeGreaterThanOrEqual(before);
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
