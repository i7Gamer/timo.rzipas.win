// The pure checks behind the Ask reflow gate (reflow-chromium.test.ts).
import { describe, expect, it } from 'vitest';
import {
  pageProblems,
  reflowProblems,
  SUBPIXEL_TOLERANCE_PX,
  type PanelMeasurement,
  type PanelVisit,
} from './reflow-gate';

const VIEWPORT = 320;
const GOOD_VISIT: PanelVisit = {
  status: 200,
  lang: 'de',
  panelTitle: 'Frag Timo',
};
const GOOD: PanelMeasurement = {
  viewportWidth: VIEWPORT,
  panelExtent: VIEWPORT,
  scrolling: [],
  clipped: [],
  cvLinks: 2,
  cvLinksFocused: 2,
};
const EXPECTED = { locale: 'de', panelTitle: 'Frag Timo' } as const;

describe('pageProblems: the real, localized page loaded', () => {
  it('passes the right page', () => {
    expect(pageProblems(EXPECTED, GOOD_VISIT)).toEqual([]);
  });
  it('fails a 404', () => {
    expect(pageProblems(EXPECTED, { ...GOOD_VISIT, status: 404 })).toEqual([
      'status 404, expected 200',
    ]);
  });
  it('fails a missing status', () => {
    expect(
      pageProblems(EXPECTED, { ...GOOD_VISIT, status: undefined }),
    ).toEqual(['status none, expected 200']);
  });
  it('fails the other language', () => {
    expect(pageProblems(EXPECTED, { ...GOOD_VISIT, lang: 'en' })).toEqual([
      'html lang "en", expected "de"',
    ]);
    expect(pageProblems(EXPECTED, { ...GOOD_VISIT, lang: null })[0]).toContain(
      'none',
    );
  });
  it('fails a page without the localized Ask panel', () => {
    expect(
      pageProblems(EXPECTED, { ...GOOD_VISIT, panelTitle: null }),
    ).toHaveLength(1);
    expect(
      pageProblems(EXPECTED, { ...GOOD_VISIT, panelTitle: 'Ask Timo' }),
    ).toHaveLength(1);
  });
});

describe('reflowProblems', () => {
  it('passes a panel that fits', () => {
    expect(reflowProblems(GOOD)).toEqual([]);
  });
  it('allows sub-pixel rounding but not a real overflow', () => {
    expect(
      reflowProblems({
        ...GOOD,
        panelExtent: VIEWPORT + SUBPIXEL_TOLERANCE_PX,
      }),
    ).toEqual([]);
    expect(
      reflowProblems({
        ...GOOD,
        panelExtent: VIEWPORT + SUBPIXEL_TOLERANCE_PX + 1,
      })[0],
    ).toMatch(/horizontal overflow/);
  });
  it('names a part that scrolls sideways', () => {
    expect(reflowProblems({ ...GOOD, scrolling: ['<div>log'] })).toEqual([
      '<div>log scrolls horizontally',
    ]);
  });
  it('names each clipped control and what clips it', () => {
    const problems = reflowProblems({
      ...GOOD,
      clipped: [{ control: '<a>CV', clippedBy: 'viewport' }],
    });
    expect(problems).toEqual(['<a>CV is cut off by viewport']);
  });
  it('fails when a CV link is missing or unreachable by keyboard', () => {
    expect(
      reflowProblems({ ...GOOD, cvLinks: 1, cvLinksFocused: 1 })[0],
    ).toMatch(/both CV links/);
    expect(reflowProblems({ ...GOOD, cvLinksFocused: 1 })[0]).toMatch(
      /keyboard focus/,
    );
  });
});
