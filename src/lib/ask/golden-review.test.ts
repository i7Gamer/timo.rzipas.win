// Golden cases for review items A1-A5, against both built content indexes
// (dist/ask-index/{en,de}) and the in-process gateway with controlled
// selectors. Skipped until `ASK_WORK=index npm run build` has produced them.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { askModel } from '../../../services/ask/selection.ts';
import type { SelectFacts } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { planQuestion } from './clause-plan';
import { cvUnavailableSwitch } from './cv-download';
import { asksDetail } from './recorded-details';
import { namesNoEvent } from './requested-attribute';
import { approvedAnswer } from './reviewed-questions';
import { findSiteContent, parseSiteContent } from './site-content';

const SIGNAL_MS = 1_000;
const SINGLE_CALL = 1;
const WEBSITE = 'portfolio-website-architecture';
const DISTRACTOR = 'portfolio-spoken-languages';
const INDEX_DIST = 'dist/ask-index';
const LOCALES: Locale[] = ['en', 'de'];
const built = LOCALES.every((tree) =>
  LOCALES.every((lang) =>
    existsSync(`${INDEX_DIST}/${tree}/ask-content-${lang}.json`),
  ),
);

type Verdict = 'answer' | 'partial' | 'unknown';
const SELECTORS: { name: string; verdict: Verdict; selects: boolean }[] = [
  { name: 'optimistic', verdict: 'answer', selects: true },
  { name: 'partial', verdict: 'partial', selects: true },
  { name: 'abstaining', verdict: 'unknown', selects: false },
];

async function gateway(
  question: string,
  locale: Locale,
  ids: string[],
  verdict: Verdict,
  selects: boolean,
) {
  const candidates = ids.map((id) => facts.find((fact) => fact.id === id)!);
  const slots = selects ? candidates.map((_, index) => index + 1) : [];
  const selector: SelectFacts = vi.fn(async () => ({ slots, status: verdict }));
  const result = await askModel(
    selector,
    question,
    locale,
    candidates,
    AbortSignal.timeout(SIGNAL_MS),
  );
  return { result, calls: vi.mocked(selector).mock.calls.length };
}

describe('A1 through the gateway: every retained id supports the question', () => {
  const HOSTING: [string, Locale, Verdict][] = [
    ['How is this website hosted?', 'en', 'answer'],
    ['Wie wird diese Website gehostet?', 'de', 'answer'],
    ['Does the hosting for this website include backups?', 'en', 'partial'],
    ['Enthält das Hosting dieser Website Backups?', 'de', 'partial'],
  ];

  describe.each(SELECTORS)('$name selector', ({ verdict, selects }) => {
    it.each(HOSTING)('%s', async (question, locale, expected) => {
      for (const ids of [
        [WEBSITE, DISTRACTOR],
        [DISTRACTOR, WEBSITE],
      ]) {
        const { result, calls } = await gateway(
          question,
          locale,
          ids,
          verdict,
          selects,
        );
        expect(calls).toBe(SINGLE_CALL);
        if (!selects) {
          expect(result?.claims ?? []).toEqual([]);
          continue;
        }
        expect(result?.status).toBe(expected);
        expect(result?.claims.map(({ id }) => id)).toEqual([WEBSITE]);
      }
    });
  });
});

describe('A2/A3 plans make no model call', () => {
  it.each([
    ['Which projects are listed on your CV?', 'en'],
    ['Welche Projekte stehen in deinem Lebenslauf?', 'de'],
  ] as const)('%s: the reviewed CV inventory, no file', (question, locale) => {
    expect(approvedAnswer(normalize(question), question)?.ids).toEqual([
      'cv-projects',
    ]);
    expect(planQuestion(question, locale).documents ?? []).toEqual([]);
  });

  it.each([
    ['And in Swedish?', 'Send me the CV'],
    ['Und auf Schwedisch?', 'Schick mir den Lebenslauf'],
  ])('%s after a CV request: unavailable edition, no file', (follow, first) => {
    const offered = planQuestion(first, 'en').documents ?? [];
    expect(offered.length).toBeGreaterThan(0);
    expect(cvUnavailableSwitch(follow, offered)).toBe(true);
    expect(planQuestion(follow, 'en', offered).documents ?? []).toEqual([]);
  });
});

describe.skipIf(!built).each(LOCALES)('A4 against the %s tree', (tree) => {
  describe.each(LOCALES)('%s index', (lang) => {
    const index = built
      ? parseSiteContent(
          JSON.parse(
            readFileSync(
              `${INDEX_DIST}/${tree}/ask-content-${lang}.json`,
              'utf8',
            ),
          ),
          lang,
        )!
      : null;
    const VAGUE = lang === 'de' ? 'Wann war das?' : 'When was that?';

    it('a vague detail question names no event and asks for a detail', () => {
      expect(asksDetail(normalize(VAGUE))).toBe(true);
      expect(namesNoEvent(normalize(VAGUE))).toBe(true);
    });

    it('with a subject, the answer cites only that subject page', () => {
      const page = index!.pages.find((entry) =>
        /carini/i.test(JSON.stringify(entry)),
      );
      expect(page).toBeDefined();
      const subject = { href: page!.href, label: page!.title };
      const answer = findSiteContent(VAGUE, index!, 'related', subject);
      const hrefs = (answer?.sources ?? []).map(
        ({ href }) => href.split('#')[0],
      );
      expect(hrefs.every((href) => href === page!.href.split('#')[0])).toBe(
        true,
      );
    });
  });
});
