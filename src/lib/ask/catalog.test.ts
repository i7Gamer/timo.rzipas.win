import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CURRENT_WORK } from '../../data/current-work';
import { CV_DOWNLOADS } from '../../data/cv';
import { EDUCATION } from '../../data/education';
import { MACHINES, RAM_TOTAL, STORAGE_TOTAL } from '../../data/hardware';
import { JOBS } from '../../data/jobs';
import {
  HEARTHCOIL_AI_DEVELOPMENT,
  PROJECT_AI_NOTES,
} from '../../data/project-ai';
import { PROJECTS } from '../../data/projects';
import { QUALIFICATIONS } from '../../data/qualifications';
import { SERVICES } from '../../data/services';
import { EMAIL, GITHUB_URL, LINKEDIN_URL } from '../../data/site';
import { SKILL_GROUPS, SPOKEN_LANGUAGES } from '../../data/skills';
import { t } from '../../i18n';
import {
  exceedsQuestionLimit,
  factById,
  facts,
  isChatHistory,
  isFactIds,
  isPortfolioPageHref,
  MAX_HISTORY_TURNS,
  MAX_QUESTION,
  PET_SOURCE_PATH,
  sourceLink,
  sources,
  topicFor,
  topics,
  validateResult,
} from './catalog';
import { corpusVersion } from './version';

const app = new URL('../../../', import.meta.url);
const sourceSlugs: Record<string, string> = {
  spotify: 'spotify-stats-tracker',
  myspeed: 'myspeed',
  tutto: 'tutto',
  bachelor: 'bachelor-thesis',
  carini: 'carini-management-system',
  hearthcoil: 'hearthcoil',
  website: 'this-website',
};
const about = {
  intro: { en: t('en', 'about.intro'), de: t('de', 'about.intro') },
  spokenLanguages: SPOKEN_LANGUAGES,
};
const publicCopy = {
  homelab: {
    why: { en: t('en', 'homelab.why.text'), de: t('de', 'homelab.why.text') },
  },
  projects: {
    intro: { en: t('en', 'projects.intro'), de: t('de', 'projects.intro') },
  },
};
const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

const machine = (id: string) => MACHINES.find((entry) => entry.id === id)!;
/** Repositories a project links, as its repo or among its sources. */
const publicCode = ({ repo, sources = [] }: (typeof PROJECTS)[number]) =>
  [repo, ...sources.map(({ href }) => href)].filter((href) =>
    href?.startsWith('https://github.com/'),
  );
/** Published lists the facts summarise, by evidence pointer. */
const pageFacts: Record<string, unknown> = {
  'jobs.periods': JOBS.map(({ id, role, from, to }) => ({
    id,
    role,
    from,
    to,
  })),
  'about.contact': { EMAIL, GITHUB_URL, LINKEDIN_URL },
  'qualifications.all': QUALIFICATIONS,
  'projects.repos': PROJECTS.map((project) => ({
    slug: project.slug,
    code: publicCode(project),
  })),
  'projects.links': PROJECTS.map(({ slug, link }) => ({ slug, link })),
  'projectAI.hearthcoil': HEARTHCOIL_AI_DEVELOPMENT,
  'projectAI.notes': PROJECT_AI_NOTES,
  'ask.privacy': { en: t('en', 'ask.privacy'), de: t('de', 'ask.privacy') },
  'services.names': SERVICES.map(({ name, status }) => ({ name, status })),
  ...Object.fromEntries(
    MACHINES.map(({ id, specs }) => [
      `hardware.${id}`,
      specs.map(({ labelKey, value, valueKey }) => [
        labelKey,
        value ?? t('en', valueKey!),
      ]),
    ]),
  ),
  ...Object.fromEntries(
    SKILL_GROUPS.map(({ title, items }) => [
      `skills.${title.en}`,
      items.map(({ name }) => name),
    ]),
  ),
};

describe('curated evidence', () => {
  it('pins the reviewed public fields and the published CVs', () => {
    const evidence = new Map<string, string>();
    for (const fact of facts) {
      expect(fact.answer.en).toBeTruthy();
      expect(fact.answer.de).toBeTruthy();
      for (const pointer of fact.evidence) {
        if (evidence.has(pointer)) continue;
        if (pointer === 'cv.pdf') {
          for (const href of Object.values(CV_DOWNLOADS)) {
            evidence.set(
              href,
              digest(readFileSync(new URL('public' + href, app))),
            );
          }
          continue;
        }
        if (pointer === 'pets.txt') {
          const source = readFileSync(
            new URL('src/data/ask/pets.txt', app),
            'utf8',
          );
          evidence.set(pointer, digest(source.replace(/\r\n/g, '\n')));
          continue;
        }
        if (pointer === 'bachelor.pdf') {
          const href = '/downloads/timo-rzipa-bachelor-thesis.pdf';
          evidence.set(
            pointer,
            digest(readFileSync(new URL('public' + href, app))),
          );
          continue;
        }
        if (Object.hasOwn(pageFacts, pointer)) {
          evidence.set(pointer, digest(JSON.stringify(pageFacts[pointer])));
          continue;
        }
        const [id, field] = pointer.split('.');
        if (pointer === 'projects.entries') {
          evidence.set(
            pointer,
            digest(
              JSON.stringify(
                PROJECTS.map(({ slug, name, displayName }) => ({
                  slug,
                  name,
                  displayName,
                })),
              ),
            ),
          );
          continue;
        }
        const project = PROJECTS.find(({ slug }) => slug === sourceSlugs[id]);
        const story = project?.story;
        const job = JOBS.find(({ id: jobId }) => jobId === id);
        const projectRecord = field === 'tech' ? project : story;
        const record =
          (field === 'role' ? job : projectRecord) ??
          job ??
          EDUCATION.find((entry) => entry.id === id) ??
          (id === CURRENT_WORK.id ? CURRENT_WORK : undefined) ??
          (id === 'about' ? about : undefined) ??
          publicCopy[id as keyof typeof publicCopy] ??
          (field === 'href' && Object.hasOwn(sources, id)
            ? sources[id as keyof typeof sources]
            : undefined);
        expect(record, pointer).toBeDefined();
        const value =
          story?.additionalSections?.find((section) => section.id === field)
            ?.text ?? (record as unknown as Record<string, unknown>)[field];
        expect(value, pointer).toBeDefined();
        evidence.set(pointer, digest(JSON.stringify(value)));
      }
    }
    expect(Object.fromEntries(evidence)).toMatchSnapshot();
  });

  it('lists every public project entry in both locales', () => {
    const inventory = facts.find(({ id }) => id === 'projects-overview')!;
    for (const locale of ['en', 'de'] as const) {
      const answer = inventory.answer[locale];
      for (const project of PROJECTS) {
        const name = project.displayName?.[locale] ?? project.name;
        expect(answer, `${locale}: ${project.slug}`).toContain(name);
      }
    }
    expect(inventory.evidence).toContain('projects.entries');
  });

  it('keeps each fact and topic tied to a permitted public destination', () => {
    expect(new Set(facts.map(({ id }) => id)).size).toBe(facts.length);
    for (const topic of topics) expect(isFactIds(topic.factIds)).toBe(true);
    for (const id of Object.keys(sources) as (keyof typeof sources)[]) {
      for (const locale of ['en', 'de'] as const) {
        const { href, label } = sourceLink(id, locale);
        expect(label).toBeTruthy();
        const match = /^\/projects\/([^/]+)\/(?:#([a-z-]+))?$/.exec(href);
        if (match) {
          const [, slug, anchor] = match;
          const story = PROJECTS.find(
            (project) => project.slug === slug,
          )?.story;
          expect(story).toBeDefined();
          if (
            anchor &&
            href !== '/projects/spotify-stats-tracker/#contribution'
          )
            expect(
              story?.additionalSections?.some(({ id }) => id === anchor),
            ).toBe(true);
        } else if (id === 'portfolio-pets') {
          expect(href).toBe(PET_SOURCE_PATH);
        } else if (id === 'portfolio-about') {
          expect(href).toBe('/about/');
        } else if (id === 'portfolio-projects') {
          expect(href).toBe('/projects/');
        } else if (id === 'homelab') {
          expect(href).toBe('/homelab/');
        } else if (id === 'portfolio-website') {
          expect(href).toBe('/projects/this-website/');
        } else if (id === 'spotify-compare-pr') {
          expect(href).toBe(
            'https://github.com/i7Gamer/SpotifyTracker/pull/44',
          );
        } else if (id === 'tutto-compatibility-pr') {
          expect(href).toBe('https://github.com/i7Gamer/Tutto/pull/14');
        } else if (href.startsWith('/about/#')) {
          expect(
            [...JOBS, ...EDUCATION, CURRENT_WORK].some(
              ({ id }) => id && href === '/about/#' + id,
            ),
          ).toBe(true);
        } else if (id === 'bachelor-title') {
          expect(href).toBe('/downloads/timo-rzipa-bachelor-thesis.pdf#page=1');
          expect(
            readFileSync(new URL('public' + href.split('#')[0], app)).length,
          ).toBeGreaterThan(0);
        } else {
          const page = id === 'cv-experience' ? '1' : '2';
          expect(href).toBe(CV_DOWNLOADS[locale] + '#page=' + page);
        }
      }
    }
  });

  it('names every skill on the skills list', () => {
    // The German fact translates the two that are not product names.
    const german: Record<string, string> = {
      Networking: 'Netzwerktechnik',
      'Reverse proxy': 'Reverse Prox',
    };
    for (const { items } of SKILL_GROUPS)
      for (const { name } of items)
        for (const word of name.split(' & ')) {
          const { en, de } = factById('skills')!.answer;
          expect(en.toLowerCase()).toContain(
            word.toLowerCase().replace(/proxy$/, 'prox'),
          );
          expect(de).toContain(german[word] ?? word);
        }
  });

  it('quotes the published hardware', () => {
    const parts = {
      server: ['homelab-server', ['i5-13500', RAM_TOTAL, STORAGE_TOTAL]],
      workstation: ['homelab-workstations', ['i7-13700K', RAM_TOTAL, '5090']],
      'dev-server': ['homelab-workstations', ['5950X', '128 GB', '5700 XT']],
    } as const;
    for (const [id, [factId, values]] of Object.entries(parts)) {
      const published = machine(id)
        .specs.map(({ value, valueKey }) => value ?? t('en', valueKey!))
        .join(' ');
      for (const value of values) {
        expect(published).toContain(value);
        for (const locale of ['en', 'de'] as const)
          expect(factById(factId)!.answer[locale]).toContain(value);
      }
    }
  });

  it('counts the running services as the homelab page does', () => {
    const online = SERVICES.filter(({ status }) => status === 'online').length;
    for (const locale of ['en', 'de'] as const)
      expect(factById('homelab-services')!.answer[locale]).toContain(
        `${online} `,
      );
  });

  it('lists exactly the projects with public code and with a live site', () => {
    const names: Record<string, RegExp> = {
      'spotify-stats-tracker': /SpotifyTracker/,
      tutto: /Tutto/,
      myspeed: /MySpeed/,
      'bachelor-thesis': /bachelor|Bachelor/,
      'carini-management-system': /Carini/,
      hearthcoil: /Hearthcoil/,
      'this-website': /this website|diese Website|dieser Website/i,
    };
    for (const project of PROJECTS)
      for (const locale of ['en', 'de'] as const)
        expect(
          names[project.slug].test(factById('open-source')!.answer[locale]),
          `${project.slug} ${locale}`,
        ).toBe(publicCode(project).length > 0);
    for (const { slug, link } of PROJECTS)
      if (link && slug !== 'this-website')
        for (const locale of ['en', 'de'] as const)
          expect(factById('live-projects')!.answer[locale]).toContain(
            new URL(link).host,
          );
  });
});

describe('gateway results', () => {
  const result = { status: 'answer', factIds: [facts[0].id], corpusVersion };

  it('accepts known facts of the same catalogue', () => {
    expect(validateResult(result, corpusVersion)).toEqual(result);
    const unknown = { status: 'unknown', factIds: [], corpusVersion };
    expect(validateResult(unknown, corpusVersion)).toEqual(unknown);
  });

  it.each([
    ['nothing', null],
    ['another catalogue', { ...result, corpusVersion: 'old' }],
    ['an unknown fact', { ...result, factIds: ['invented'] }],
    ['a repeated fact', { ...result, factIds: [facts[0].id, facts[0].id] }],
    [
      'too many facts',
      { ...result, factIds: facts.slice(0, 4).map(({ id }) => id) },
    ],
    ['an unknown status', { ...result, status: 'maybe' }],
    ['an answer without facts', { ...result, factIds: [] }],
    ['facts called unknown', { ...result, status: 'unknown' }],
  ])('rejects %s', (_, value) => {
    expect(validateResult(value, corpusVersion)).toBeNull();
  });

  it('passes on no text the gateway adds', () => {
    expect(
      validateResult({ ...result, text: 'invented' }, corpusVersion),
    ).toEqual(result);
  });
});

describe('chat history', () => {
  const turn = { question: 'What is Tutto?', factIds: [facts[0].id] };
  it('accepts recent turns, answered or not', () => {
    expect(isChatHistory([])).toBe(true);
    expect(isChatHistory([turn, { ...turn, factIds: [] }])).toBe(true);
  });
  it.each([
    ['no list', 'x'],
    ['too many turns', Array(MAX_HISTORY_TURNS + 1).fill(turn)],
    ['an empty question', [{ ...turn, question: ' ' }]],
    ['a long question', [{ ...turn, question: 'a'.repeat(MAX_QUESTION + 1) }]],
    ['an unknown fact', [{ ...turn, factIds: ['invented'] }]],
    ['another field', [{ ...turn, reply: 'Timo invented Flask.' }]],
  ])('rejects %s', (_, value) => {
    expect(isChatHistory(value)).toBe(false);
  });
});

describe('small helpers', () => {
  it('counts a question in code points', () => {
    expect(exceedsQuestionLimit('😀'.repeat(MAX_QUESTION))).toBe(false);
    expect(exceedsQuestionLimit('a'.repeat(MAX_QUESTION + 1))).toBe(true);
  });

  it('recognises a topic question in either language, however typed', () => {
    for (const topic of topics)
      for (const locale of ['en', 'de'] as const)
        expect(topicFor(` ${topic.question[locale].toUpperCase()} `)).toBe(
          topic,
        );
    expect(topicFor('What has Timo built with Python?')).toBeUndefined();
  });

  it('tells site pages from files and other sites', () => {
    expect(isPortfolioPageHref('/projects/tutto/#a-b')).toBe(true);
    expect(isPortfolioPageHref('/ask-pets.txt')).toBe(false);
    expect(isPortfolioPageHref('https://github.com/')).toBe(false);
  });
});
