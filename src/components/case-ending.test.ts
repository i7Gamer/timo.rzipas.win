import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

import { CV_DOWNLOADS } from '../data/cv';
import { MYSPEED_STORY, TUTTO_STORY } from '../data/project-stories';
import { PROJECTS } from '../data/projects';
import { EMAIL, SITE_URL } from '../data/site';
import { LOCALES } from '../i18n';
import About from '../pages/about.astro';
import CasePage from '../pages/projects/[slug].astro';
import CaseEnding from './CaseEnding.astro';

describe('case study endings', () => {
  it.each(LOCALES)('offers named, native actions in %s', async (locale) => {
    const container = await AstroContainer.create();
    const doc = new Window().document;
    doc.body.innerHTML = await container.renderToString(CaseEnding, {
      props: { locale },
    });
    const actions = [...doc.querySelectorAll('a')];
    const other = locale === 'en' ? 'de' : 'en';
    expect(actions.map((a) => a.getAttribute('href'))).toEqual([
      '/about/#experience',
      CV_DOWNLOADS[locale],
      CV_DOWNLOADS[other],
      `mailto:${EMAIL}`,
    ]);
    expect(actions[0].textContent.trim()).toBe(
      locale === 'en' ? 'Work experience' : 'Berufserfahrung',
    );
    expect(actions[3].textContent.trim()).toBe(
      locale === 'en' ? 'Email' : 'E-Mail schreiben',
    );
    expect(doc.querySelector('#case-evidence')).toBeNull();
  });

  it.each([
    ['i7Gamer/MySpeed', MYSPEED_STORY, 2],
    ['i7Gamer/Tutto', TUTTO_STORY, 1],
  ] as const)(
    'links %s claims to fixed source revisions',
    async (repo, story, count) => {
      const container = await AstroContainer.create();
      for (const locale of LOCALES) {
        const doc = new Window().document;
        doc.body.innerHTML = await container.renderToString(CaseEnding, {
          props: { locale, evidence: story.evidence },
        });
        const links = [
          ...doc.querySelectorAll('[aria-labelledby="case-evidence"] a'),
        ];
        expect(links).toHaveLength(count);
        for (const [index, anchor] of links.entries()) {
          const link = new URL(anchor.getAttribute('href') ?? '');
          expect(link.origin).toBe('https://github.com');
          expect(link.pathname.startsWith(`/${repo}/blob/`)).toBe(true);
          expect(link.pathname).toMatch(/\/blob\/[a-f0-9]{40}\//);
          expect(link.hash).toMatch(/^#L\d+-L\d+$/);
          expect(anchor.textContent.trim()).toBe(
            story.evidence![index].label[locale],
          );
        }
      }
    },
  );

  it('puts the actions after the case and links to the actual experience heading', async () => {
    const container = await AstroContainer.create({
      astroConfig: { site: SITE_URL },
    });
    const project = PROJECTS.find(({ slug }) => slug === 'tutto')!;
    const doc = new Window().document;
    doc.body.innerHTML = await container.renderToString(CasePage, {
      request: new Request(`${SITE_URL}/projects/tutto/`),
      props: { project },
    });
    expect(
      doc
        .querySelector('main article ~ [aria-labelledby="case-next"] a')
        ?.getAttribute('href'),
    ).toBe('/about/#experience');
    doc.body.innerHTML = await container.renderToString(About, {
      request: new Request(`${SITE_URL}/about/`),
    });
    expect(doc.querySelector('main h2#experience')?.textContent).toContain(
      'Experience',
    );
  });
});
