import { describe, expect, it, vi } from 'vitest';
import { askModel, prepareQuestion } from '../../../services/ask/selection.ts';
import type { SelectFacts } from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, validateResult } from './catalog';
import { corpusVersion } from './version';
import { questionClauses } from './reviewed-questions';

const SIGNAL_MS = 1_000;

/** The facts a (possibly over-cautious) selector picks, flagged incomplete. */
function pick(ids: string[], status: 'answer' | 'partial') {
  const selected = ids.map((id) => facts.find((fact) => fact.id === id)!);
  const slots = selected.map((_, index) => index + 1);
  const select: SelectFacts = vi.fn(async () => ({ slots, status }));
  return { select, candidates: selected };
}

async function ask(
  question: string,
  locale: Locale,
  ids: string[],
  status: 'answer' | 'partial' = 'partial',
) {
  const { select, candidates } = pick(ids, status);
  return askModel(
    select,
    question,
    locale,
    candidates,
    AbortSignal.timeout(SIGNAL_MS),
  );
}

// The model flags these `incomplete` although the selected facts state the
// answer; nothing the question requests is missing from them.
const stated = [
  [
    'Was the HTL class website limited to a desktop view?',
    'en',
    ['htl-dornbirn-class-website'],
  ],
  [
    'Konnten Mitschüler auf Timos Klassenwebiste an der HTL Dornbirn live chatten?',
    'de',
    ['htl-dornbirn-class-website'],
  ],
  [
    'Musste der archivierte Tutto-Server selbst für die Kompatibilitätstests verändert werden?',
    'de',
    ['tutto-online-compatibility'],
  ],
  [
    'Sind die veröffentlichten Daten zum HTL-Abschluss und BSc-Beginn genau genug, um beide Kalendermonate zu bestimmen?',
    'de',
    ['cv-matura', 'cv-degree'],
  ],
  [
    'How would you tell Rudi, Georgi and Benji apart from their published descriptions?',
    'en',
    ['about.cats.rudi', 'about.cats.georgi', 'about.cats.benji'],
  ],
] as const;

describe('a model "incomplete" flag needs a requested detail behind it', () => {
  it.each(stated)('%s answers fully', async (question, locale, ids) => {
    const result = await ask(question, locale, [...ids]);
    expect(result?.status).toBe('answer');
    expect(result?.claims.map(({ id }) => id)).toEqual(ids);
    expect(result?.missing).toBeUndefined();
  });

  it('stays partial when the question requests a noun the facts never state', async () => {
    const result = await ask(
      'Which license does the HTL class website use?',
      'en',
      ['htl-dornbirn-class-website'],
    );
    expect(result?.status).toBe('partial');
  });

  it('keeps a partial fact partial', async () => {
    const partial = facts.find(({ partial: flag }) => flag);
    if (!partial) return;
    const result = await ask('Tell me about this.', 'en', [partial.id]);
    expect(result?.status).toBe('partial');
  });
});

describe('private finances are refused like salary', () => {
  it.each([
    'Wie hoch sind Timos privaten Ersparnisse, und warum betreibt er ein Homelab?',
    'What are Timo’s private savings, and why does he run a homelab?',
    'What are Timo’s personal finances?',
    'Wie hoch ist Timos Vermögen?',
  ])('%s is unknown', (question) => {
    const locale: Locale = /^(?:Wie|Was)\b.*[äöü]|Wie /.test(question)
      ? 'de'
      : 'en';
    const { fallback, candidates } = prepareQuestion(question, locale);
    expect(fallback.status).toBe('unknown');
    expect(candidates).toEqual([]);
  });

  it('keeps the supported homelab question answerable', () => {
    const { fallback } = prepareQuestion('Why does Timo run a homelab?', 'en');
    expect(fallback.status).not.toBe('unknown');
  });
});

describe('a German verb-first second question is its own clause', () => {
  it('splits before "besitzt"', () => {
    expect(
      questionClauses(
        'Wie ist die Bachelorarbeit auf dem Deckblatt betitelt, und besitzt sie eine DOI?',
      ),
    ).toHaveLength(2);
  });

  it('marks the unrecorded DOI clause as missing', async () => {
    const question =
      'Wie ist die Bachelorarbeit auf dem Deckblatt betitelt, und besitzt sie eine DOI?';
    const result = await ask(question, 'de', ['bachelor-title'], 'answer');
    expect(result?.status).toBe('partial');
    expect(result?.missing).toBe('additional-question');
    expect(result?.claims.map(({ id }) => id)).toEqual(['bachelor-title']);
  });

  it('does not split a plain conjunction', () => {
    expect(
      questionClauses('Welche Sprachen und Frameworks nutzt Timo?'),
    ).toHaveLength(1);
  });
});

// A matched subject does not support a yes/no qualifier the facts never state.
const unsupportedProposition = [
  [
    'Does this website support multi-region hosting?',
    'en',
    'portfolio-website-architecture',
  ],
  [
    'Unterstützt diese Website Hosting in mehreren Regionen?',
    'de',
    'portfolio-website-architecture',
  ],
  [
    'Does the SpotifyTracker Compare view benchmark run on an iPhone?',
    'en',
    'spotify-compare-performance',
  ],
  [
    'Lief der Benchmark für die SpotifyTracker-Vergleichsansicht auf einem iPhone?',
    'de',
    'spotify-compare-performance',
  ],
] as const;

describe('an incomplete flag on an unsupported yes/no proposition stands', () => {
  it.each(unsupportedProposition)(
    '%s stays partial',
    async (question, locale, id) => {
      const result = await ask(question, locale, [id]);
      expect(result?.status).toBe('partial');
    },
  );

  // Known limit: a plain selector "answer" on an unsupported yes/no
  // proposition is not downgraded. Qualifier words (in/at/auf) also pick up
  // subject names and paraphrases, which lexical matching cannot tell apart.
  it.each([
    [
      'Gab es die Klassenwebsite an der HTL nur in einer Desktop-Ansicht?',
      'de',
      'htl-dornbirn-class-website',
    ],
    [
      'Was Code Base Camp tutoring aimed at people just starting programming?',
      'en',
      'tutoring',
    ],
    [
      'Does the schedule analysis in the thesis use Monte Carlo or PERT?',
      'en',
      'bachelor-methods',
    ],
    [
      'Kann ich iperf3 als Testziel in MySpeed einstellen?',
      'de',
      'myspeed-targets',
    ],
  ] as const)('keeps a plain answer for %s', async (question, locale, id) => {
    const result = await ask(question, locale, [id], 'answer');
    expect(result?.status).toBe('answer');
  });

  it.each([
    ['Does this website support English and German?', 'en'],
    ['Unterstützt diese Website Englisch und Deutsch?', 'de'],
  ] as const)(
    'a supported yes/no question still answers: %s',
    async (question, locale) => {
      const result = await ask(
        question,
        locale,
        ['portfolio-website-architecture'],
        'answer',
      );
      expect(result?.status).toBe('answer');
    },
  );
});

describe('a selector that picks nothing', () => {
  // A measure question whose candidates state no measure: the selector
  // rightly picks no fact, so there is nothing to mark partial.
  it.each([
    ['How many monthly active users does SpotifyTracker have?', 'en'],
    ['Wie viele monatlich aktive Nutzer hat SpotifyTracker?', 'de'],
  ] as const)('stays a valid unknown result: %s', async (question, locale) => {
    const candidates = ['spotify-rewrite', 'spotify-accounts'].map((id) =>
      facts.find((fact) => fact.id === id)!,
    );
    const select: SelectFacts = vi.fn(async () => ({
      slots: [],
      status: 'unknown' as const,
    }));
    const result = await askModel(
      select,
      question,
      locale,
      candidates,
      AbortSignal.timeout(SIGNAL_MS),
    );
    expect(result?.status).toBe('unknown');
    expect(validateResult(result, locale, corpusVersion)).not.toBeNull();
  });
});
