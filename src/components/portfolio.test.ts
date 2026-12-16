import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, it } from 'vitest';

import { HEARTHCOIL_AI_DEVELOPMENT } from '../data/project-ai';
import { PROJECTS } from '../data/projects';
import { Window } from 'happy-dom';
import { LOCALES } from '../i18n';
import type { Project } from '../lib/projects';
import ProjectCard from './ProjectCard.astro';
import ProjectStory from './ProjectStory.astro';
import TimelineItem from './TimelineItem.astro';

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

const project: Project = {
  slug: 'example',
  name: 'Example',
  tagline: { en: 'A useful tool', de: 'Ein nützliches Werkzeug' },
  description: { en: 'Short description', de: 'Kurze Beschreibung' },
  tech: ['TypeScript'],
  status: 'archived',
  featured: false,
  order: 1,
  story: {
    problem: { en: 'The problem', de: 'Die Ausgangslage' },
    contribution: { en: 'My contribution', de: 'Meine Arbeit' },
    decisions: { en: 'The decision', de: 'Die Entscheidung' },
    outcome: { en: 'The result', de: 'Das Ergebnis' },
  },
};

describe('portfolio components', () => {
  it('uses a localized project display name in the German story', async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(ProjectStory, {
      props: {
        project: {
          ...project,
          name: 'Bachelor thesis',
          displayName: { en: 'Bachelor thesis', de: 'Bachelorarbeit' },
        },
        locale: 'de',
      },
    });

    expect(html).toContain('>Bachelorarbeit</h1>');
    expect(html).not.toContain('>Bachelor thesis</h1>');
  });

  it.each(LOCALES)(
    'renders readable, localized project screenshots in %s',
    async (locale) => {
      const container = await AstroContainer.create();
      const illustrated = PROJECTS.find((entry) => entry.slug === 'myspeed')!;
      const html = await container.renderToString(ProjectStory, {
        props: { project: illustrated, locale },
      });
      const document = new Window().document;
      document.body.innerHTML = html;
      const figures = document.querySelectorAll('figure');
      expect(figures).toHaveLength(illustrated.story!.images!.length);
      figures.forEach((figure, index) => {
        const source = illustrated.story!.images![index];
        const img = figure.querySelector('img')!;
        expect(img.getAttribute('alt')).toBe(source.alt[locale]);
        expect(img.getAttribute('loading')).toBe('lazy');
        expect(Number(img.getAttribute('width'))).toBeGreaterThan(0);
        expect(Number(img.getAttribute('height'))).toBeGreaterThan(0);
        const fullSize = img.closest('a');
        const url = new URL(
          fullSize!.getAttribute('href')!,
          'https://example.com',
        );
        expect(url.searchParams.get('w')).toBe(String(source.image.width));
        expect(url.searchParams.get('f')).toBe('webp');
        expect(fullSize?.textContent).toContain(
          locale === 'en'
            ? 'Open full-size image'
            : 'Bild in voller Größe öffnen',
        );
        expect(figure.textContent).toContain(source.caption[locale]);
      });
      expect(document.querySelectorAll('h1')).toHaveLength(1);
    },
  );

  it.each(LOCALES)(
    'links a story and uses the requested card heading in %s',
    async (locale) => {
      const container = await AstroContainer.create();
      const html = await container.renderToString(ProjectCard, {
        props: { project, locale, headingLevel: 'h2' },
      });
      expect(html).toMatch(/<h2\b/);
      expect(html).toContain('href="/projects/example/"');
      expect(html).not.toContain('target="_blank"');
    },
  );

  it.each(LOCALES)(
    'shows a decorative logo on cards and story headers that have one in %s',
    async (locale) => {
      const container = await AstroContainer.create();
      const withLogo = PROJECTS.find((p) => p.slug === 'tutto')!;
      for (const [component, props] of [
        [ProjectCard, { project: withLogo, locale }],
        [ProjectStory, { project: withLogo, locale }],
      ] as const) {
        const document = new Window().document;
        document.body.innerHTML = await container.renderToString(component, {
          props,
        });
        const logos = document.querySelectorAll('img[data-project-logo]');
        expect(logos).toHaveLength(1);
        expect(logos[0].getAttribute('alt')).toBe('');
        expect(Number(logos[0].getAttribute('width'))).toBeGreaterThan(0);
      }
      const story = new Window().document;
      story.body.innerHTML = await container.renderToString(ProjectStory, {
        props: { project: withLogo, locale },
      });
      expect(story.querySelector('header [data-project-logo]')).not.toBeNull();
    },
  );

  it.each(LOCALES)(
    'renders the AI section only on the Hearthcoil story in %s',
    async (locale) => {
      const container = await AstroContainer.create();
      for (const project of PROJECTS.filter(({ story }) => story)) {
        const html = await container.renderToString(ProjectStory, {
          props: { project, locale },
        });
        const document = new Window().document;
        document.body.innerHTML = html;
        const section = document.querySelector('#ai-usage');
        if (project.slug === 'hearthcoil') {
          const development = section?.querySelector('p')?.textContent?.trim();
          expect(development).toBe(HEARTHCOIL_AI_DEVELOPMENT[locale]);
          expect(development).toMatch(
            locale === 'en' ? /^I use Claude Code/ : /^Ich setze Claude Code/,
          );
          expect(section?.textContent).toContain(
            locale === 'en' ? 'AI use' : 'KI-Einsatz',
          );
          expect(section?.textContent).toContain(
            locale === 'en'
              ? 'Hearthcoil’s gameplay runs without language models.'
              : 'Hearthcoil verwendet im Spiel keine Sprachmodelle.',
          );
        } else {
          expect(section).toBeNull();
        }
      }
    },
  );

  it('omits the AI section for projects without verified notes', async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(ProjectStory, {
      props: { project, locale: 'en' },
    });
    expect(html).not.toContain('id="ai-usage"');
  });
  it('renders no logo for projects without one', async () => {
    const container = await AstroContainer.create();
    for (const component of [ProjectCard, ProjectStory]) {
      const html = await container.renderToString(component, {
        props: { project, locale: 'en' },
      });
      expect(html).not.toContain('data-project-logo');
    }
  });

  it('renders a link-free project without an empty actions row', async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(ProjectCard, {
      props: { project: { ...project, story: undefined }, locale: 'en' },
    });
    expect(html).toMatch(/<h3\b/);
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('data-project-actions');
  });

  it.each(LOCALES)(
    'renders complete story content and no empty media/links in %s',
    async (locale) => {
      const container = await AstroContainer.create();
      const html = await container.renderToString(ProjectStory, {
        props: { project, locale },
      });
      expect(html).toMatch(/<h1\b/);
      for (const section of [
        'problem',
        'contribution',
        'decisions',
        'outcome',
      ] as const)
        expect(html).toContain(project.story![section][locale]);
      expect(html).toContain('href="/projects/"');
      expect(html).not.toContain('<figure');
      expect(html).not.toContain('data-project-external');
    },
  );

  it('renders provenance, the diagram, and external links', async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(ProjectStory, {
      props: {
        locale: 'en',
        project: {
          ...project,
          repo: 'https://github.com/example/tool',
          link: 'https://example.com',
          story: {
            ...project.story!,
            provenance: {
              en: 'Based on an earlier project',
              de: 'Basiert auf einem früheren Projekt',
            },
            upstream: 'https://github.com/example/original',
            diagram: {
              title: { en: 'A turn', de: 'Ein Zug' },
              steps: [
                { en: 'Draw', de: 'Ziehen' },
                { en: 'Roll', de: 'Würfeln' },
              ],
            },
          },
        },
      },
    });
    expect(html).toContain('Based on an earlier project');
    expect(html).toContain('https://github.com/example/original');
    expect(html).toContain('Draw');
    expect(html).toContain('Roll');
    expect(html).toContain('data-project-external');
    const document = new Window().document;
    document.body.innerHTML = html;
    const external = document.querySelector('[data-project-external]')!;
    expect(external.closest('header')).not.toBeNull();
    expect(external.className).not.toContain('border-t');
    const firstSection = document.querySelector('section')!;
    expect(
      external.compareDocumentPosition(firstSection) & FOLLOWING,
    ).toBeTruthy();
  });

  it.each([undefined, []])(
    'omits absent/empty timeline highlights',
    async (highlights) => {
      const container = await AstroContainer.create();
      const html = await container.renderToString(TimelineItem, {
        props: { period: '2018', title: 'Degree', highlights },
      });
      expect(html).not.toContain('<ul');
    },
  );

  it('renders an anchored job with useful highlights', async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(TimelineItem, {
      props: {
        id: 'abacus',
        period: '2019 – present',
        title: 'Software Engineer',
        highlights: ['Automatic document processing', 'Maintenance'],
      },
    });
    expect(html).toContain('id="abacus"');
    expect(html).toContain('Automatic document processing');
    expect(html).toContain('Maintenance');
  });
});
