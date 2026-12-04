// Real-Chromium reflow gate for the Ask panel (WCAG 1.4.10 / 1.4.4): in both
// languages, at the narrowest and a common phone width, with normal and
// doubled default text, the opened panel with a CV answer must fit the viewport
// without horizontal scrolling, every link and button must lie inside the
// viewport and every ancestor that clips it, and keyboard focus must reach both
// CV links. Each navigation first proves it loaded the real, localized Ask
// page, so a 404 or the other language fails instead of passing on a page with
// nothing to overflow. Runs against the dist/ask-index build trees, the locale
// chosen by cookie as nginx does, when one of these is set:
//
//   ASK_RACE_DIST  dist/ask-index; the test serves it itself (CI job)
//   ASK_RACE_URL   an already running locale-negotiating server
//
//   ASK_WORK=index pnpm build
//   ASK_RACE_DIST=dist/ask-index pnpm vitest run reflow-chromium
//
// ASK_CHROMIUM_PATH selects an installed browser.
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocaleServer } from '../../../scripts/locale-server.ts';
import { t, type Locale } from '../../i18n';
import {
  CV_FILE_COUNT,
  pageProblems,
  reflowProblems,
  SUBPIXEL_TOLERANCE_PX,
  type PanelMeasurement,
} from './reflow-gate';

const raceUrl = process.env.ASK_RACE_URL;
const raceDist = process.env.ASK_RACE_DIST;
const enabled = Boolean(raceUrl || raceDist);
const LOCALES: Locale[] = ['en', 'de'];
/** WCAG 1.4.10's reference width, and a common current phone width. */
const VIEWPORT_WIDTHS = [320, 390] as const;
const VIEWPORT_HEIGHT_PX = 800;
/** Chromium's default text sizes, and the doubled size of a low-vision visitor. */
const DEFAULT_FONT_PX = 16;
const DEFAULT_FIXED_FONT_PX = 13;
const TEXT_SCALES = [1, 2] as const;
/** Starting or closing Chromium on Windows can outlast the default 10 s hook limit under load. */
const BROWSER_HOOK_TIMEOUT_MS = 30_000;
const SETTLE_MS = 5_000;
const TEST_TIMEOUT_MS = 45_000;
const LABEL_CHARS = 60;
const PANEL = '[data-ask-work]';
/** The model-free CV request each locale uses; both PDFs come back as links. */
const CV_QUESTION: Record<Locale, string> = {
  en: 'Send me the CV',
  de: 'Schick mir den Lebenslauf',
};
const LONGEST_FOCUS_WALK = 60;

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

async function openContext(
  locale: Locale,
  width: number,
  scale: number,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width, height: VIEWPORT_HEIGHT_PX },
  });
  await context.addCookies([{ name: 'lang', value: locale, url: origin }]);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.setFontSizes', {
    fontSizes: {
      standard: Math.round(DEFAULT_FONT_PX * scale),
      fixed: Math.round(DEFAULT_FIXED_FONT_PX * scale),
    },
  });
  return { context, page };
}

/** The panel's extent, sideways scrolling parts and clipped controls. */
function measure(
  page: Page,
): Promise<Pick<PanelMeasurement, 'panelExtent' | 'scrolling' | 'clipped'>> {
  const limits = { slack: SUBPIXEL_TOLERANCE_PX, labelChars: LABEL_CHARS };
  return page.evaluate(({ slack, labelChars }) => {
    const nameOf = (element: Element) => {
      const label = (element.textContent ?? '').trim().replace(/\s+/g, ' ');
      return `<${element.tagName.toLowerCase()}>${label.slice(0, labelChars)}`;
    };
    const viewport = document.documentElement.clientWidth;
    const root = document.querySelector('section[data-ask-exclude]')!;
    const parts = [root, ...root.querySelectorAll('*')].filter(
      (element) =>
        !(element instanceof SVGElement) &&
        element.checkVisibility({ visibilityProperty: true }) &&
        // Screen-reader-only text is clipped to a pixel on purpose.
        element.clientWidth > slack,
    );
    const scrolling = parts
      .filter(
        (part) =>
          part.clientWidth > 0 && part.scrollWidth > part.clientWidth + slack,
      )
      .map(nameOf);
    const panelExtent = Math.max(
      ...parts.map((part) => part.getBoundingClientRect().right),
    );
    const clipped: { control: string; clippedBy: string }[] = [];
    const controls = root.querySelectorAll<HTMLElement>(
      'a[href], button, summary, textarea',
    );
    for (const control of controls) {
      if (!control.checkVisibility({ visibilityProperty: true })) continue;
      const box = control.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const report = (clippedBy: string) =>
        clipped.push({ control: nameOf(control), clippedBy });
      if (box.left < -slack || box.right > viewport + slack) {
        report('viewport');
        continue;
      }
      for (
        let parent = control.parentElement;
        parent && parent !== document.documentElement;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        if (style.display === 'contents' || style.overflowX === 'visible')
          continue;
        const outer = parent.getBoundingClientRect();
        const left = outer.left + parent.clientLeft;
        if (
          box.left < left - slack ||
          box.right > left + parent.clientWidth + slack
        ) {
          report(nameOf(parent));
          break;
        }
      }
    }
    return { panelExtent, scrolling, clipped };
  }, limits);
}

/** Tabs from the question field until both CV links held focus (or gives up). */
async function cvLinksReachedByKeyboard(page: Page) {
  const links = page.locator(`${PANEL} [data-ask-result] a[download]`);
  const total = await links.count();
  const reached = new Set<number>();
  await page.locator(`${PANEL} textarea`).focus();
  for (
    let step = 0;
    step < LONGEST_FOCUS_WALK && reached.size < total;
    step++
  ) {
    await page.keyboard.press('Tab');
    const index = await links.evaluateAll((nodes) =>
      nodes.indexOf(document.activeElement as HTMLAnchorElement),
    );
    if (index >= 0) reached.add(index);
  }
  if (reached.size < total) {
    // Links sit before the field in reading order: walk backwards as well.
    await page.locator(`${PANEL} textarea`).focus();
    for (
      let step = 0;
      step < LONGEST_FOCUS_WALK && reached.size < total;
      step++
    ) {
      await page.keyboard.press('Shift+Tab');
      const index = await links.evaluateAll((nodes) =>
        nodes.indexOf(document.activeElement as HTMLAnchorElement),
      );
      if (index >= 0) reached.add(index);
    }
  }
  return { total, reached: reached.size };
}

describe.skipIf(!enabled).each(LOCALES)(
  'Ask reflow in Chromium (%s)',
  (locale) => {
    describe.each(VIEWPORT_WIDTHS)('%i px wide', (width) => {
      it.each(TEXT_SCALES)(
        'fits with text at %ix: panel, starters, CV links',
        async (scale) => {
          const { context, page } = await openContext(locale, width, scale);
          try {
            const response = await page.goto('/');
            const visit = await page.evaluate(() => ({
              lang: document.documentElement.getAttribute('lang'),
              panelTitle:
                document.querySelector('#ask-work-title')?.textContent ?? null,
            }));
            expect(
              pageProblems(
                { locale, panelTitle: t(locale, 'ask.title') },
                { status: response?.status(), ...visit },
              ),
            ).toEqual([]);
            const panel = page.locator(PANEL);
            await panel.locator('summary.ask-summary').first().click();
            const input = panel.locator('textarea');
            await input.waitFor({ state: 'visible', timeout: SETTLE_MS });
            // The starter prompts are on screen before the first question.
            const starterProblems = reflowProblems({
              viewportWidth: width,
              ...(await measure(page)),
              cvLinks: CV_FILE_COUNT,
              cvLinksFocused: CV_FILE_COUNT,
            });
            expect(starterProblems, 'starters').toEqual([]);
            await input.fill(CV_QUESTION[locale]);
            await input.press('Enter');
            const downloads = panel.locator('[data-ask-result] a[download]');
            await downloads.first().waitFor({ timeout: SETTLE_MS });
            const keyboard = await cvLinksReachedByKeyboard(page);
            expect(
              reflowProblems({
                viewportWidth: width,
                ...(await measure(page)),
                cvLinks: keyboard.total,
                cvLinksFocused: keyboard.reached,
              }),
            ).toEqual([]);
          } finally {
            await context.close();
          }
        },
        TEST_TIMEOUT_MS,
      );
    });
  },
);
