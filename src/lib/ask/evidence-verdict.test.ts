import { describe, expect, it, vi } from 'vitest';
import { askModel } from '../../../services/ask/selection.ts';
import type { SelectFacts } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { approvedAnswer } from './reviewed-questions';
import { establishesRelation } from './requested-attribute';

const EN: Locale = 'en';
const DE: Locale = 'de';
const SIGNAL_MS = 1_000;
const TUTTO_MODES = 'tutto-modes';
const WEBSITE = 'portfolio-website-architecture';
/** The nouns the Tutto modes route itself answers. */
const ROUTE_REQUESTS = ['multiplayer', 'mehrspieler', 'mode', 'modes', 'modi'];
const DISTRACTOR = 'portfolio-spoken-languages';

/** The facts a controlled selector picks, in its order, flagged as given. */
async function select(
  question: string,
  locale: Locale,
  ids: string[],
  status: 'answer' | 'partial',
) {
  const candidates = ids.map((id) => facts.find((fact) => fact.id === id)!);
  const slots = candidates.map((_, index) => index + 1);
  const selector: SelectFacts = vi.fn(async () => ({ slots, status }));
  const result = await askModel(
    selector,
    question,
    locale,
    candidates,
    AbortSignal.timeout(SIGNAL_MS),
  );
  return { result, selector };
}

describe('a route answers the relation it was reviewed for, and nothing else', () => {
  it.each([
    ['Which multiplayer modes does Tutto have?', true],
    ['Welche Mehrspielermodi hat Tutto?', true],
    ['Which multiplayer modes in Tutto require a subscription?', false],
    ['Welche Mehrspielermodi in Tutto erfordern ein Abo?', false],
    ['Which multiplayer modes in Tutto are for subscribers?', false],
    ['Welche Mehrspielermodi in Tutto sind für Abonnenten?', false],
  ])('%s: reviewed route %s', (question, answers) => {
    const answer = approvedAnswer(normalize(question), question);
    expect(answer?.ids ?? []).toEqual(answers ? [TUTTO_MODES] : []);
  });

  it.each([
    ['Which multiplayer modes in Tutto require a subscription?', false],
    ['Welche Mehrspielermodi in Tutto erfordern ein Abo?', false],
    ['Which multiplayer modes in Tutto are for subscribers?', false],
    ['Welche Mehrspielermodi in Tutto sind für Abonnenten?', false],
    ['Which multiplayer modes does Tutto have?', true],
    ['Welche Mehrspielermodi hat Tutto?', true],
  ])('%s: establishes %s', (question, established) => {
    expect(
      establishesRelation(normalize(question), [TUTTO_MODES], ROUTE_REQUESTS),
    ).toBe(established);
  });
});

describe('the gateway verdict of a why question that presupposes a relation', () => {
  const cases = [
    ['Why does the hosting for this website include backups?', EN],
    ['Warum enthält das Hosting dieser Website Backups?', DE],
  ] as const;

  it.each(cases)(
    '%s: the model’s partial is not promoted to an answer',
    async (question, locale) => {
      const { result } = await select(question, locale, [WEBSITE], 'partial');
      expect(result?.status).toBe('partial');
      expect(result?.claims.map(({ id }) => id)).toEqual([WEBSITE]);
    },
  );

  it.each(cases)(
    '%s: a distractor and a reordered selection give the same verdict',
    async (question, locale) => {
      const verdicts = [];
      for (const ids of [
        [WEBSITE, DISTRACTOR],
        [DISTRACTOR, WEBSITE],
      ]) {
        const { result } = await select(question, locale, ids, 'partial');
        verdicts.push({
          status: result?.status,
          ids: result?.claims.map(({ id }) => id).sort(),
        });
      }
      expect(verdicts[1]).toEqual(verdicts[0]);
      expect(verdicts[0].status).toBe('partial');
      expect(verdicts[0].ids).toContain(WEBSITE);
    },
  );

  it('a why question the facts only answer with how stays partial', async () => {
    const { result } = await select(
      'Why is this website hosted?',
      EN,
      [WEBSITE],
      'answer',
    );
    expect(result?.status).toBe('partial');
    expect(result?.claims.map(({ id }) => id)).toEqual([WEBSITE]);
  });
});

describe('completeness comes from what the retained facts cover, not the selector flag', () => {
  const yesNo = [
    ['Does the hosting for this website include backups?', EN],
    ['Enthält das Hosting dieser Website Backups?', DE],
  ] as const;
  const how = [
    ['How is this website hosted?', EN],
    ['Wie wird diese Website gehostet?', DE],
  ] as const;

  it.each(yesNo)(
    '%s: an optimistic answer flag does not make it complete',
    async (question, locale) => {
      for (const status of ['answer', 'partial'] as const) {
        const { result } = await select(question, locale, [WEBSITE], status);
        expect(result?.status).toBe('partial');
      }
    },
  );

  it.each(how)(
    '%s: an unrelated distractor is not retained, in either order',
    async (question, locale) => {
      for (const ids of [
        [WEBSITE, DISTRACTOR],
        [DISTRACTOR, WEBSITE],
      ]) {
        const { result } = await select(question, locale, ids, 'answer');
        expect(result?.status).toBe('answer');
        expect(result?.claims.map(({ id }) => id)).toEqual([WEBSITE]);
      }
    },
  );

  it.each(how)(
    '%s: a partial flag on a covered question still answers',
    async (question, locale) => {
      const { result } = await select(question, locale, [WEBSITE], 'partial');
      expect(result?.status).toBe('answer');
    },
  );
});

describe('a why question whose reason the fact states is complete', () => {
  const COILWATCH = 'coilwatch-mobile-dashboard';
  const reasons = [
    [
      'Why did Timo go with a compact list for Coilwatch instead of big cards?',
      EN,
    ],
    [
      'Warum hat Timo in Coilwatch eine kompakte Liste statt grosser Karten gewählt?',
      DE,
    ],
  ] as const;

  it.each(reasons)('%s', async (question, locale) => {
    for (const status of ['answer', 'partial'] as const) {
      const { result } = await select(question, locale, [COILWATCH], status);
      expect(result?.status).toBe('answer');
      expect(result?.claims.map(({ id }) => id)).toEqual([COILWATCH]);
    }
  });

  it.each([
    ['Why did Timo choose a bottom navigation for Coilwatch?', EN],
    ['Warum hat Timo in Coilwatch eine untere Navigation gewählt?', DE],
  ] as const)(
    '%s: a reason the fact does not state stays partial',
    async (question, locale) => {
      const { result } = await select(question, locale, [COILWATCH], 'answer');
      expect(result?.status).not.toBe('answer');
    },
  );

  it.each(cases())(
    '%s: the backups why stays not complete',
    async (question, locale) => {
      const { result } = await select(question, locale, [WEBSITE], 'answer');
      expect(result?.status).not.toBe('answer');
    },
  );
});

function cases() {
  return [
    ['Why does the hosting for this website include backups?', EN],
    ['Warum enthält das Hosting dieser Website Backups?', DE],
  ] as const;
}
