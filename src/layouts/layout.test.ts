import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { SITE_URL } from '../data/site';

const SRC_DIR = join(import.meta.dirname, '..');

function read(file: string): string {
  return readFileSync(join(SRC_DIR, file), 'utf8');
}

/** flex-wrap without a variant, i.e. wrapping at every width. */
const UNCONDITIONAL_WRAP = /(?<![\w:-])flex-wrap\b/;

/** Every max-width utility a file asks for, in source order. */
function maxWidthUtilities(file: string): string[] {
  return [...read(file).matchAll(/\bmax-w-[a-z0-9[\]-]+/g)].map(([hit]) => hit);
}

/** Header, main and footer frame the same column, so they must agree on it. */
const CHROME_FILES = [
  'layouts/BaseLayout.astro',
  'components/Header.astro',
  'components/Footer.astro',
];

describe('page container', () => {
  it('sets the content width exactly once per chrome file', () => {
    for (const file of CHROME_FILES) {
      expect(maxWidthUtilities(file), file).toHaveLength(1);
    }
  });

  it('uses one shared width in header, main and footer', () => {
    const used = new Set(CHROME_FILES.flatMap(maxWidthUtilities));
    expect([...used]).toEqual(['max-w-page']);
  });

  it('takes that width from a theme token, not a repeated scale step', () => {
    expect(read('styles/global.css')).toMatch(/--container-page:\s*[\d.]+rem;/);
  });
});

describe('hero terminal', () => {
  it('may shrink below the width of its own content', () => {
    // Its command lines are whitespace-nowrap behind an overflow-x-auto
    // scroller. Without min-w-0 that content-based minimum sizes the grid
    // track instead, and the whole hero overflows narrow viewports.
    const openingTag = /<div\b[^>]*\bdata-hero-terminal\b[^>]*>/.exec(
      read('pages/index.astro'),
    )?.[0];
    expect(openingTag).toMatch(/\bmin-w-0\b/);
  });
});

/** Every .astro file, so the shared-idiom guards below cover the whole site. */
const ASTRO_FILES = readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.astro'))
  .map((file) => file.split(sep).join('/'));

describe('shared idioms', () => {
  it('covers the whole site', () => {
    expect(ASTRO_FILES.length).toBeGreaterThan(5);
  });

  it('routes every panel surface through the panel utilities', () => {
    // border + bg + line colour together IS the panel; a file that spells
    // it out again is a second implementation waiting to drift.
    for (const file of ASTRO_FILES) {
      expect(read(file), file).not.toMatch(/border-line[^"']*\bbg-panel\b/);
    }
  });

  it('routes every button through the btn utilities', () => {
    // The shared box is rounded-md px-4 py-2 font-mono text-sm.
    for (const file of ASTRO_FILES) {
      expect(read(file), file).not.toMatch(/\brounded-md px-4 py-2\b/);
    }
  });
});

describe('header', () => {
  it('keeps the navigation on the same row as the logo and controls on mobile', () => {
    const header = read('components/Header.astro');
    const rowTag = /<div\b[^>]*>/.exec(header)?.[0];
    const navTag = /<nav\b[^>]*>/.exec(header)?.[0];

    // These three utilities previously forced a second row below sm,
    // increasing the sticky header height even when the links fit.
    expect(rowTag).not.toMatch(UNCONDITIONAL_WRAP);
    expect(navTag).not.toMatch(/\border-last\b/);
    expect(navTag).not.toMatch(/\bw-full\b/);
  });

  it('wraps the row and the links only below xs, at a large text size', () => {
    const header = read('components/Header.astro');
    const rowTag = /<div\b[^>]*>/.exec(header)?.[0];
    const navTag = /<nav\b[^>]*>/.exec(header)?.[0];
    for (const tag of [rowTag, navTag]) {
      expect(tag).toContain('@max-xs:flex-wrap');
      expect(tag).not.toMatch(UNCONDITIONAL_WRAP);
    }
  });

  it('switches both navigations at the same font-relative width', () => {
    const header = read('components/Header.astro');
    const navTag = /<nav\b[^>]*>/.exec(header)?.[0];
    const menuTag = /<details\b[^>]*>/.exec(header)?.[0];
    expect(header).toContain('@container');
    expect(navTag).toContain('@min-[25rem]:flex');
    expect(menuTag).toContain('@min-[25rem]:hidden');
  });
});

describe('vertical rhythm', () => {
  const CONTENT_PAGES = [
    'pages/index.astro',
    'pages/about.astro',
    'pages/homelab.astro',
    'pages/projects.astro',
  ];

  it('pads every content page the same', () => {
    for (const page of CONTENT_PAGES) {
      expect(read(page), page).toMatch(/\bpy-10\b/);
    }
  });

  it('separates stacked sections with the same gap everywhere', () => {
    for (const page of CONTENT_PAGES.filter((p) => !p.includes('projects'))) {
      expect(read(page), page).toContain('space-y-16');
      expect(read(page), page).not.toContain('space-y-10');
    }
  });

  it('keeps no one-off section padding on the home page', () => {
    expect(read('pages/index.astro')).not.toMatch(/\bpt-2 pb-16\b|\bpb-16\b/);
  });
});

describe('page metadata', () => {
  const DESCRIBED_PAGES = [
    ['pages/about.astro', 'about.intro'],
    ['pages/homelab.astro', 'homelab.intro'],
    ['pages/projects.astro', 'projects.intro'],
  ] as const;

  it('gives each main interior page its own localized description', () => {
    for (const [page, descriptionKey] of DESCRIBED_PAGES) {
      expect(read(page), page).toContain(
        `description={t(locale, '${descriptionKey}')}`,
      );
    }
  });
});

describe('hero', () => {
  it('splits into equal columns so the terminal gets a full-width line', () => {
    expect(read('pages/index.astro')).toMatch(/\blg:grid-cols-2\b/);
  });
});

describe('BaseLayout render', () => {
  // Loading Astro's container and compiling the layout can take longer than a
  // single test's 5s budget when the machine is busy, so both load once, up
  // front, with a budget of their own.
  const SETUP_TIMEOUT_MS = 30_000;
  let render: () => Promise<string>;
  beforeAll(async () => {
    const { experimental_AstroContainer: AstroContainer } =
      await import('astro/container');
    const { default: BaseLayout } = await import('./BaseLayout.astro');
    // The layout builds canonical and og:image URLs from Astro.site.
    const container = await AstroContainer.create({
      astroConfig: { site: SITE_URL },
    });
    render = () =>
      container.renderToString(BaseLayout, {
        request: new Request('https://timo.rzipas.win/about/'),
        slots: { default: '<p>body copy</p>' },
      });
  }, SETUP_TIMEOUT_MS);

  it('starts in the default theme with the canonical URL of the page', async () => {
    const html = await render();
    expect(html).toContain('<html lang="en" class="dark">');
    expect(html).toContain(
      'rel="canonical" href="https://timo.rzipas.win/about/"',
    );
    expect(html).toContain('body copy');
  });

  // The bootstrap must sit after Astro's CSP <meta>, which is appended to
  // <head>, so it belongs at the very start of <body>.
  it('runs the theme bootstrap as the first thing in the body', async () => {
    const html = await render();
    const body = html.indexOf('<body');
    const bootstrap = html.indexOf('var config = {"storageKey"');
    expect(bootstrap).toBeGreaterThan(body);
    expect(html.slice(body, bootstrap)).not.toContain('<a ');
    expect(html).not.toContain('define:vars');
  });
});
