// Real-Chromium reflow gate (WCAG 1.4.10 / 1.4.4): every page, in both
// locales, at phone widths and at the normal and a doubled default text size,
// must fit the viewport without horizontal scrolling, and no focusable
// control may be cut off by a container that clips it. Measures rendered
// bounds, not screenshots. Runs against the real per-locale build trees
// (dist/<locale>), the locale chosen by cookie as nginx does, when set:
//
//   REFLOW_DIST  dist; the test serves it itself
//   REFLOW_URL   an already running locale-negotiating server
//
//   pnpm build
//   REFLOW_DIST=dist pnpm vitest run reflow-chromium
//
// ASK_CHROMIUM_PATH selects an installed browser.
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLocaleServer } from '../../scripts/locale-server.ts';
import { PROJECTS } from '../data/projects';
import { HOME_HREF, PAGES, pageHref, type PageSlug } from '../data/routes';
import { LOCALES, type Locale } from '../i18n';
import { projectHref, storyProjects } from './projects';

const reflowUrl = process.env.REFLOW_URL;
const reflowDist = process.env.REFLOW_DIST;
const enabled = Boolean(reflowUrl || reflowDist);

/** WCAG 1.4.10's reference width, and a common current phone width. */
const NARROWEST_VIEWPORT_PX = 320;
const PHONE_VIEWPORT_PX = 390;
const VIEWPORT_WIDTHS = [NARROWEST_VIEWPORT_PX, PHONE_VIEWPORT_PX] as const;
const VIEWPORT_HEIGHT_PX = 800;

/** Chromium's defaults, and the doubled size a low-vision visitor might set. */
const DEFAULT_FONT_PX = 16;
const DEFAULT_FIXED_FONT_PX = 13;
const NORMAL_TEXT = 1;
const DOUBLED_TEXT = 2;
const TEXT_SCALES = [NORMAL_TEXT, DOUBLED_TEXT] as const;

/** Rounding of fractional layout; anything larger is a real overflow. */
const SUBPIXEL_TOLERANCE_PX = 1;
/** How much of a failing control's text the report quotes. */
const LABEL_CHARS = 60;
const TEST_TIMEOUT_MS = 60_000;

/**
 * A desktop pointer with full motion, and a touch phone that asked for less
 * motion — the touch profile switches the hero terminal to its 1rem font.
 */
const PROFILES = [
  { name: 'mouse', hasTouch: false, isMobile: false, motion: 'no-preference' },
  {
    name: 'touch, reduced motion',
    hasTouch: true,
    isMobile: true,
    motion: 'reduce',
  },
] as const;

const PATHS = [
  HOME_HREF,
  ...(Object.keys(PAGES) as PageSlug[]).map(pageHref),
  ...storyProjects(PROJECTS).map((project) => projectHref(project.slug)),
  '/404.html',
];

let browser: Browser;
let origin = '';
let stopServer: (() => Promise<void>) | undefined;

beforeAll(async () => {
  if (!enabled) return;
  if (reflowUrl) origin = new URL(reflowUrl).origin;
  else {
    const server = await startLocaleServer(reflowDist!);
    origin = server.origin;
    stopServer = server.close;
  }
  browser = await chromium.launch({
    executablePath: process.env.ASK_CHROMIUM_PATH || undefined,
  });
});
afterAll(async () => {
  await browser?.close();
  await stopServer?.();
});

interface Problem {
  control: string;
  rect: { left: number; right: number; top: number; bottom: number };
  clippedBy: string;
}

interface Measurement {
  rootFontPx: number;
  coarsePointer: boolean;
  reducedMotion: boolean;
  viewportWidth: number;
  scrollWidth: number;
  clipped: Problem[];
}

/**
 * Opens every disclosure (so the mobile menu's panel is measured too), then
 * focuses every visible focusable control in turn (so a skip link shows at
 * its focused size) and checks its border box against the viewport and
 * against every ancestor that clips it: horizontally for any non-visible
 * overflow, vertically only for hidden/clip up to the nearest vertical
 * scroller, since scrolling down to a control is allowed (focusing it
 * would scroll it into view).
 */
function measure(page: Page): Promise<Measurement> {
  const limits = { slack: SUBPIXEL_TOLERANCE_PX, labelChars: LABEL_CHARS };
  return page.evaluate(({ slack, labelChars }) => {
    for (const details of document.querySelectorAll('details'))
      details.open = true;
    const FOCUSABLE =
      'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
    const nameOf = (element: Element) => {
      const label = (element.textContent ?? '').trim().replace(/\s+/g, ' ');
      const classes = element.getAttribute('class') ?? '';
      return `<${element.tagName.toLowerCase()} class="${classes}">${label.slice(0, labelChars)}`;
    };
    const viewport = document.documentElement.clientWidth;
    const clipped: Problem[] = [];
    for (const control of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
      if (control.matches(':disabled')) continue;
      control.focus({ preventScroll: true });
      if (!control.checkVisibility({ visibilityProperty: true })) continue;
      const box = control.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const rect = {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
      };
      const report = (clippedBy: string) =>
        clipped.push({ control: nameOf(control), rect, clippedBy });
      if (rect.left < -slack || rect.right > viewport + slack) {
        report('viewport');
        continue;
      }
      let scrollsY = false;
      for (
        let parent = control.parentElement;
        parent && parent !== document.documentElement;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        if (style.display === 'contents') continue;
        const outer = parent.getBoundingClientRect();
        const left = outer.left + parent.clientLeft;
        const top = outer.top + parent.clientTop;
        const clipsX = style.overflowX !== 'visible';
        const clipsY =
          !scrollsY &&
          (style.overflowY === 'hidden' || style.overflowY === 'clip');
        const outX =
          rect.left < left - slack ||
          rect.right > left + parent.clientWidth + slack;
        const outY =
          rect.top < top - slack ||
          rect.bottom > top + parent.clientHeight + slack;
        if ((clipsX && outX) || (clipsY && outY)) {
          report(nameOf(parent));
          break;
        }
        scrollsY ||= style.overflowY === 'auto' || style.overflowY === 'scroll';
      }
    }
    (document.activeElement as HTMLElement | null)?.blur();
    return {
      rootFontPx: parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      coarsePointer: matchMedia('(pointer: coarse)').matches,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      viewportWidth: viewport,
      scrollWidth: document.documentElement.scrollWidth,
      clipped,
    };
  }, limits);
}

describe.skipIf(!enabled).each(PROFILES)(
  'Chromium reflow ($name)',
  (profile) => {
    describe.each(LOCALES as Locale[])('%s', (locale) => {
      describe.each(VIEWPORT_WIDTHS)('%i px', (width) => {
        it.each(TEXT_SCALES)(
          'fits every page at %ix the default text size',
          async (scale) => {
            const context = await browser.newContext({
              baseURL: origin,
              viewport: { width, height: VIEWPORT_HEIGHT_PX },
              hasTouch: profile.hasTouch,
              isMobile: profile.isMobile,
              reducedMotion: profile.motion,
            });
            await context.addCookies([
              { name: 'lang', value: locale, url: origin },
            ]);
            const page = await context.newPage();
            const cdp = await context.newCDPSession(page);
            await cdp.send('Page.setFontSizes', {
              fontSizes: {
                standard: DEFAULT_FONT_PX * scale,
                fixed: DEFAULT_FIXED_FONT_PX * scale,
              },
            });
            const failures: string[] = [];
            try {
              for (const path of PATHS) {
                await page.goto(path, { waitUntil: 'load' });
                await page.evaluate(() =>
                  document.fonts.ready.then(() => undefined),
                );
                const result = await measure(page);
                // The emulation really took effect, or the gate proves nothing.
                expect(result.rootFontPx, path).toBe(DEFAULT_FONT_PX * scale);
                expect(result.coarsePointer, path).toBe(profile.hasTouch);
                expect(result.reducedMotion, path).toBe(
                  profile.motion === 'reduce',
                );
                if (
                  result.scrollWidth >
                  result.viewportWidth + SUBPIXEL_TOLERANCE_PX
                )
                  failures.push(
                    `${path}: page ${result.scrollWidth}px wide in a ${result.viewportWidth}px viewport`,
                  );
                for (const problem of result.clipped)
                  failures.push(
                    `${path}: ${problem.control} [${Math.round(problem.rect.left)}–${Math.round(problem.rect.right)}] clipped by ${problem.clippedBy}`,
                  );
              }
            } finally {
              await context.close();
            }
            expect(failures).toEqual([]);
          },
          TEST_TIMEOUT_MS,
        );
      });
    });
  },
);

async function newLargeTextPage(context: BrowserContext, locale: Locale) {
  await context.addCookies([{ name: 'lang', value: locale, url: origin }]);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.setFontSizes', {
    fontSizes: {
      standard: DEFAULT_FONT_PX * DOUBLED_TEXT,
      fixed: DEFAULT_FIXED_FONT_PX * DOUBLED_TEXT,
    },
  });
  return page;
}

/** A sticky header may cover a control even when all ancestor sizes are correct. */
const SHORT_HEIGHT = 480;
describe.skipIf(!enabled).each(LOCALES as Locale[])(
  'keyboard focus on a short %s page',
  (locale) => {
    it.each([HOME_HREF, pageHref('projects')])(
      'does not cover focused links on %s',
      async (path) => {
        const context = await browser.newContext({
          baseURL: origin,
          viewport: { width: NARROWEST_VIEWPORT_PX, height: SHORT_HEIGHT },
          reducedMotion: 'reduce',
        });
        try {
          const page = await newLargeTextPage(context, locale);
          expect((await page.goto(path))?.ok()).toBe(true);
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          expect(
            await page
              .locator('html')
              .evaluate((el) => getComputedStyle(el).fontSize),
          ).toBe('32px');
          const controls = await page
            .locator('a[href],button,summary,input,textarea,select,[tabindex]')
            .count();
          for (const key of ['Tab', 'Shift+Tab']) {
            let checked = 0;
            for (let index = 0; index < controls; index++) {
              await page.keyboard.press(key);
              const hit = await page.evaluate(() => {
                const el = document.activeElement;
                const header = document.querySelector('header');
                if (
                  !header ||
                  !el ||
                  el === document.body ||
                  header.contains(el)
                )
                  return;
                const r = el.getBoundingClientRect();
                const left = Math.max(0, r.left),
                  right = Math.min(innerWidth, r.right);
                const top = Math.max(0, r.top),
                  bottom = Math.min(innerHeight, r.bottom);
                if (right <= left || bottom <= top) return;
                const ratios = [0.15, 0.5, 0.85];
                const covered = ratios.every((x) =>
                  ratios.every((y) =>
                    header.contains(
                      document.elementFromPoint(
                        left + (right - left) * x,
                        top + (bottom - top) * y,
                      ),
                    ),
                  ),
                );
                return { label: el.textContent?.trim(), covered };
              });
              if (!hit) continue;
              checked++;
              expect(hit.covered, key + ': ' + hit.label).toBe(false);
            }
            expect(checked).toBeGreaterThan(0);
          }
        } finally {
          await context.close();
        }
      },
      TEST_TIMEOUT_MS,
    );
  },
);

/** Cover the gap between a narrow phone and the usual inline navigation. */
describe.skipIf(!enabled).each(LOCALES as Locale[])(
  'mobile navigation in %s',
  (locale) => {
    it(
      'keeps the menu and language control usable with doubled text',
      async () => {
        const context = await browser.newContext({
          baseURL: origin,
          viewport: { width: NARROWEST_VIEWPORT_PX, height: SHORT_HEIGHT },
          reducedMotion: 'reduce',
        });
        try {
          const page = await newLargeTextPage(context, locale);
          const path = pageHref('projects') + '?from=nav#projects';
          expect((await page.goto(path))?.ok()).toBe(true);
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          const url = page.url();
          const header = page.locator('body > header');
          const menu = header.locator('[data-mobile-nav]');
          const summary = menu.locator('summary');
          const language = header.locator('[data-lang-switch]');
          const target = locale === 'de' ? 'en' : 'de';
          const open = () => menu.evaluate((el) => el.hasAttribute('open'));

          await summary.press('Enter');
          expect(await open()).toBe(true);
          await page.keyboard.press('Tab');
          expect(await menu.locator('a:focus').count()).toBe(1);
          expect(
            await menu.locator('[aria-current="page"]').getAttribute('href'),
          ).toBe(pageHref('projects'));
          await page.keyboard.press('Escape');
          expect(await open()).toBe(false);
          expect(
            await summary.evaluate((el) => el === document.activeElement),
          ).toBe(true);

          await page.keyboard.press('Space');
          for (const link of await menu.locator('a').all()) {
            await page.keyboard.press('Tab');
            expect(
              await link.evaluate((el) => el === document.activeElement),
            ).toBe(true);
          }
          await page.keyboard.press('Tab');
          expect(await open()).toBe(false);
          expect(
            await language.evaluate((el) => el === document.activeElement),
          ).toBe(true);
          expect(await language.getAttribute('lang')).toBe(target);

          // 640px used to force the inline row and push the theme
          // control partly off-screen at this text size.
          await page.setViewportSize({
            width: 640,
            height: VIEWPORT_HEIGHT_PX,
          });
          expect(await summary.isVisible()).toBe(true);
          expect(
            await header.evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(SUBPIXEL_TOLERANCE_PX);
          await summary.click();
          expect(await open()).toBe(true);
          await page.mouse.click(4, 4);
          expect(await open()).toBe(false);

          await Promise.all([
            page.waitForEvent('load'),
            language.press('Enter'),
          ]);
          expect(page.url()).toBe(url);
          expect(await page.locator('html').getAttribute('lang')).toBe(target);
        } finally {
          await context.close();
        }
      },
      TEST_TIMEOUT_MS,
    );
  },
);
