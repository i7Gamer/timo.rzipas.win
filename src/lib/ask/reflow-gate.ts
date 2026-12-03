// Pure checks behind the Ask reflow gate (reflow-chromium.test.ts), kept apart
// so they are tested without a browser.

const OK = 200;
const NONE = 'none';
/** Both published CV files (EN and DE) are offered by every CV answer. */
export const CV_FILE_COUNT = 2;
/** Rounding of fractional layout; anything larger is a real overflow. */
export const SUBPIXEL_TOLERANCE_PX = 1;

export interface PanelExpectation {
  locale: string;
  /** The localized Ask panel heading. */
  panelTitle: string;
}

export interface PanelVisit {
  status: number | undefined;
  lang: string | null;
  panelTitle: string | null;
}

/**
 * Why a navigation did not load the real, localized Ask page: a 404, a tree in
 * the other language or a page without the panel must fail the gate rather
 * than pass it with nothing to overflow.
 */
export function pageProblems(
  expected: PanelExpectation,
  visit: PanelVisit,
): string[] {
  const problems: string[] = [];
  if (visit.status !== OK)
    problems.push(`status ${visit.status ?? NONE}, expected ${OK}`);
  if (visit.lang !== expected.locale)
    problems.push(
      `html lang "${visit.lang ?? NONE}", expected "${expected.locale}"`,
    );
  if (visit.panelTitle !== expected.panelTitle)
    problems.push(
      `Ask panel title "${visit.panelTitle ?? NONE}", expected "${expected.panelTitle}"`,
    );
  return problems;
}

export interface ClippedControl {
  control: string;
  clippedBy: string;
}

export interface PanelMeasurement {
  viewportWidth: number;
  /** The right edge of the widest thing in the panel (its own and its parts'). */
  panelExtent: number;
  /** Panel parts that scroll sideways: their content is wider than they are. */
  scrolling: string[];
  clipped: ClippedControl[];
  cvLinks: number;
  cvLinksFocused: number;
}

/** What a measured panel (open, with a CV answer) gets wrong at one size. */
export function reflowProblems(measured: PanelMeasurement): string[] {
  const problems: string[] = [];
  if (measured.panelExtent > measured.viewportWidth + SUBPIXEL_TOLERANCE_PX)
    problems.push(
      `horizontal overflow: the panel reaches ${measured.panelExtent}px in a ${measured.viewportWidth}px viewport`,
    );
  for (const part of measured.scrolling)
    problems.push(`${part} scrolls horizontally`);
  for (const { control, clippedBy } of measured.clipped)
    problems.push(`${control} is cut off by ${clippedBy}`);
  if (measured.cvLinks !== CV_FILE_COUNT)
    problems.push(`expected both CV links, found ${measured.cvLinks}`);
  else if (measured.cvLinksFocused !== CV_FILE_COUNT)
    problems.push(
      `keyboard focus reached ${measured.cvLinksFocused} of ${CV_FILE_COUNT} CV links`,
    );
  return problems;
}
