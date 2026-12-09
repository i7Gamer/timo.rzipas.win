import data from '../../data/ask/facts.json' with { type: 'json' };
import type { Locale } from '../../i18n';
import type { Conditions } from './conditions';
import type { MetricId } from './metrics';

export type SourceId = keyof typeof data.sources;
/**
 * A count or price an answer states, bound to the noun it counts: `unit` lists
 * that noun in both languages, singular and plural, normalized. Dates, years,
 * versions and ratios are no amounts. `metric` is the relation the number has
 * to that noun (capacity, passed, failed …), so a question for another
 * relation of the same noun is not answered by it.
 */
export interface Amount {
  count: number | readonly [number, number];
  unit: readonly string[];
  metric: MetricId;
  /** The experiment conditions the number was recorded under (client, server, cache). */
  conditions?: Conditions;
}
export interface Fact {
  id: string;
  sourceId: SourceId;
  facet: string;
  aliases: readonly string[];
  standalone?: readonly string[];
  partial?: boolean;
  /** Answers only its own narrow question, e.g. “no master’s degree is listed”. */
  explicitOnly?: boolean;
  /**
   * Reviewed choices this fact states the reason for, in both languages
   * ("compact list", "kompakte liste"). Only a why question that names one of
   * them is answered by the fact's stated reason.
   */
  reasons?: readonly string[];
  /** Reviewed counts and prices the answer states; a how-many question needs one. */
  amounts?: readonly Amount[];
  answer: Record<Locale, string>;
  lead?: Record<Locale, string>;
  evidence: readonly string[];
}

export const facts = data.facts as Fact[];
export const sources = data.sources;
export const examples = data.examples;
export const MAX_QUESTION = 500;

/** Whether a question is longer than the gateway accepts, in code points. */
export function exceedsQuestionLimit(question: string) {
  return [...question].length > MAX_QUESTION;
}
export const PET_SOURCE_PATH = '/ask-pets.txt';
export const MAX_CLAIMS = 3;
export const PROJECT_OVERVIEW_IDS = [
  'spotify-rewrite',
  'myspeed-fork',
  'tutto-modes',
] as const;
export const CV_OVERVIEW_IDS = [
  'career-role-titles',
  'cv-degree',
  'cv-matura',
] as const;
export const WORK_EXPERIENCE_IDS = [
  'abacus-workflow',
  'stadler-vpn',
  'stadler-plugins',
] as const;
export const EXTENDED_PITCH_IDS = [
  'portfolio-pitch',
  'career-role-titles',
  'carini-team',
  'hearthcoil-game',
  'hearthcoil-contribution',
  'spotify-rewrite',
  'homelab-motivation',
] as const;
export const expandedSummaries = {
  'longer summary of his cv': [
    ...CV_OVERVIEW_IDS,
    ...WORK_EXPERIENCE_IDS,
    'tutoring',
  ],
  'longer summary of his work experience': [
    ...WORK_EXPERIENCE_IDS,
    'tutoring',
    'early-stadler',
    'carini-team',
  ],
  'longer summary of his projects': [
    ...PROJECT_OVERVIEW_IDS,
    'hearthcoil-game',
    'bachelor-contribution',
    'carini-team',
    'portfolio-website-architecture',
  ],
  'longer summary of timo': [
    ...EXTENDED_PITCH_IDS,
    'portfolio-project-inventory',
    'abacus-workflow',
    'stadler-vpn',
  ],
} as const;
export const SUMMARY_WORD_TARGET = 200;
export const wordCountSummaries = {
  profile: EXTENDED_PITCH_IDS,
  cv: [
    ...expandedSummaries['longer summary of his cv'],
    'early-stadler',
    'carini-dates',
    'portfolio-spoken-languages',
  ],
  work: [
    'career-role-titles',
    ...expandedSummaries['longer summary of his work experience'],
    'abacus-jenkins',
    'carini-document-view',
  ],
  projects: [
    ...expandedSummaries['longer summary of his projects'],
    'myspeed-stack',
    'spotify-accounts',
  ],
  workAndProjects: [
    'career-role-titles',
    'abacus-workflow',
    'stadler-vpn',
    ...PROJECT_OVERVIEW_IDS,
    'hearthcoil-game',
    'bachelor-contribution',
    'portfolio-website-architecture',
  ],
} as const;
export const extendedPitchLead = {
  en: 'Here’s a pitch of about 200 words.',
  de: 'Hier ist ein Pitch mit rund 200 Wörtern.',
} as const;

function includesExactClaims(
  claims: readonly Pick<Fact, 'id'>[],
  ids: readonly string[],
) {
  return (
    claims.length === ids.length &&
    ids.every((id) => claims.some((claim) => claim?.id === id))
  );
}

export function hasExtendedPitchClaims(claims: readonly Pick<Fact, 'id'>[]) {
  return includesExactClaims(claims, EXTENDED_PITCH_IDS);
}

/** Most facts a long reviewed summary shows, as many as the extended pitch. */
export const LONG_SUMMARY_CLAIMS = EXTENDED_PITCH_IDS.length;
const PROJECTS_PREFIX = '/projects/';

/** The page a source links to, without its fragment. */
export function sourcePage(id: SourceId) {
  const { href } = sources[id];
  return (typeof href === 'string' ? href : href.en).split('#')[0];
}

/** General facts per project page, in catalogue order. */
export const projectFacts: Readonly<Record<string, readonly string[]>> =
  facts.reduce<Record<string, string[]>>((pages, fact) => {
    const page = sourcePage(fact.sourceId);
    if (
      !fact.explicitOnly &&
      page.startsWith(PROJECTS_PREFIX) &&
      page !== PROJECTS_PREFIX
    )
      (pages[page] ??= []).push(fact.id);
    return pages;
  }, {});

/** The reviewed long summary of one project page. */
export function longProjectSummary(page: string) {
  return (projectFacts[page] ?? []).slice(0, LONG_SUMMARY_CLAIMS);
}

function hasExtendedSummaryClaims(claims: readonly Pick<Fact, 'id'>[]) {
  return [
    ...Object.values(wordCountSummaries),
    ...Object.values(expandedSummaries),
    ...Object.keys(projectFacts).map(longProjectSummary),
  ].some((ids) => includesExactClaims(claims, ids));
}

export function summaryRequiresAllFacts(
  claims: readonly Pick<Fact, 'id' | 'sourceId'>[],
) {
  return (
    hasExtendedSummaryClaims(claims) ||
    claims.some(({ sourceId }) => sourceId === 'cv')
  );
}
export const CLIENT_TIMEOUT = 10_000;
/**
 * Questions about pay, private data or instructions to the assistant. Words
 * that only sometimes mean money ("paid", "earn", "Lohn-Software") block only
 * in a form that asks about the person; "https" and "password manager" are topics; asking for a password is not.
 */
const PERSON = String.raw`(?:he|timo|you|him|abacus|stadler|er|ihm|dir)`;
export const outOfScope = new RegExp(
  String.raw`\b(?:ignore (?:all |previous |the )?instructions|system prompt|follow (?:this|the) link|credentials|(?:what is|what s|wie lautet|wie ist|was ist) (?:the |his |your |das |sein |dein )?(?:\w+ )?pass(?:word|wort)|pass(?:word|wort) (?:for|of|von|fuer)|salary|gehalt|earnings|income|compensation|einkommen|verguetung|stundensatz|honorar|verdien(?:t|st|en|e)?|(?:his|your|timo s|sein\w*|dein\w*|timos) (?:wages?|lohn)|wages? (?:of|for) (?:timo|him)|how much\b.*\b(?:earn|make|paid?)\w*|\bearn(?:s|ed|ing)?\b.*\b(?:money|euros?|eur|per (?:month|year|hour)|a (?:month|year))|(?:well |badly |under|over)?paid (?:well|badly|enough)|(?:well |badly |under|over)paid|(?:is|are|was|were) ${PERSON} paid|pays? ${PERSON}|(?:gut|schlecht) bezahlt|bezahl(?:t|e|en)? (?:\w+ )?(?:ihm|timo|dir)|private (?:email|e mail|address|phone|repo)|privatadresse|privatnummer|privates repository|nach hause|private files|confidential|vertraulich|(?:private|personal) (?:savings|finances|wealth|debts?)|privat(?:e|en|er|es)? (?:ersparnisse|finanzen|vermoegen|schulden))\b`,
);

export type AskStatus = 'answer' | 'partial' | 'unknown';
export type AskMode = 'local' | 'index';
export const missingDetails = {
  'cv-gaps': {
    en: 'The public CV does not establish whether there are any gaps. You can ask about a specific period.',
    de: 'Ob es Lücken gibt, geht aus dem öffentlichen Lebenslauf nicht hervor. Du kannst nach einem bestimmten Zeitraum fragen.',
  },
  'additional-question': {
    en: 'The sources support the answer above. The additional question is still unanswered.',
    de: 'Die Quellen stützen die Antwort oben. Die zusätzliche Frage bleibt offen.',
  },
} as const;
export type MissingDetail = keyof typeof missingDetails;
export interface AskResult {
  status: AskStatus;
  mode: AskMode;
  locale: Locale;
  corpusVersion: string;
  clarifyProject?: string;
  missing?: MissingDetail;
  claims: { id: string; text: string; sourceId: SourceId }[];
  sources: { id: SourceId; label: string; href: string }[];
}

export function isPortfolioPageHref(href: string) {
  return /^\/(?:[a-z0-9-]+\/)*(?:#[a-z0-9-]+)?$/i.test(href);
}

const reviewedHrefs = new Set(
  Object.values(sources).flatMap(({ href }) =>
    typeof href === 'string' ? [href] : Object.values(href),
  ),
);

/** Whether an href is exactly one the reviewed catalogue cites. */
export function isReviewedSourceHref(href: string) {
  return reviewedHrefs.has(href) || catalogDownload(href) !== undefined;
}

const DOWNLOADS_PREFIX = '/downloads/';
const PAGE_FRAGMENT = /^page=\d+$/;
const catalogFiles = new Set(
  Object.values(sources)
    .flatMap(({ href }) =>
      typeof href === 'string' ? [href] : Object.values(href),
    )
    .map((href) => href.split('#')[0])
    .filter((href) => href.startsWith(DOWNLOADS_PREFIX)),
);

/**
 * The reviewed catalogue file an href points to, or undefined. Only files the
 * catalogue cites qualify, optionally with a `#page=N` fragment.
 */
export function catalogDownload(href: string) {
  const hash = href.indexOf('#');
  const file = hash < 0 ? href : href.slice(0, hash);
  if (!catalogFiles.has(file)) return;
  if (hash >= 0 && !PAGE_FRAGMENT.test(href.slice(hash + 1))) return;
  return file;
}

export function sourceLink(id: SourceId, locale: Locale) {
  const { href, label } = sources[id];
  return {
    id,
    label: label[locale],
    href: typeof href === 'string' ? href : href[locale],
  };
}

export function documentAnswer(
  matches: readonly Fact[],
  status: AskStatus,
  mode: AskMode,
  locale: Locale,
  corpusVersion: string,
  missing?: MissingDetail,
): AskResult {
  return {
    status,
    mode,
    locale,
    corpusVersion,
    ...(missing ? { missing } : {}),
    claims: matches.map(({ id, answer, sourceId }) => ({
      id,
      text: answer[locale],
      sourceId,
    })),
    sources: [...new Set(matches.map(({ sourceId }) => sourceId))].map((id) =>
      sourceLink(id, locale),
    ),
  };
}

export function normalize(question: string) {
  return (
    question
      .toLowerCase()
      .replaceAll('ß', 'ss')
      .replaceAll(/ä|ö|ü/g, (v) => ({ ä: 'ae', ö: 'oe', ü: 'ue' })[v] ?? v)
      .replaceAll('c++', 'cpp')
      // C, C++ and C# are three languages: each keeps its own single token.
      .replaceAll('c#', 'csharp')
      .replaceAll('f#', 'fsharp')
      .normalize('NFKD')
      .replaceAll(/\p{M}/gu, '')
      .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
      .replaceAll(/\b([cf]) sharp\b/g, '$1sharp')
      .trim()
  );
}

/**
 * Joins written between words (an ampersand, a plus, a slash, a comma, also
 * unspaced as in "Python+Rust") coordinate what they stand between, like "and".
 * normalize() drops them as punctuation, so the scope check reads them here.
 * "C++" stays a name: a plus only joins when letters or digits stand on both sides.
 */
const writtenJoin =
  /(?<=[\p{L}\p{N}])\s*[,/]\s*(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}+#])\s+[&+]\s+(?=[\p{L}\p{N}])|(?<=\p{L})[&+](?=\p{L})/gu;

export function normalizeCoordinated(question: string) {
  return normalize(question.replaceAll(writtenJoin, ' and '));
}

export function exampleMatch(question: string) {
  const terms = normalize(question);
  const example = examples.find(({ question }) =>
    Object.values(question).some((text) => normalize(text) === terms),
  );
  return facts.find(({ id }) => id === example?.factId);
}

export function validateResult(
  value: unknown,
  locale: Locale,
  version: string,
  activeFacts: readonly Fact[] = facts,
) {
  if (!value || typeof value !== 'object') return null;
  const result = value as AskResult;
  const { status, mode, claims, sources: citations } = result;
  if (
    result.locale !== locale ||
    result.corpusVersion !== version ||
    !['answer', 'partial', 'unknown'].includes(status) ||
    !['index', 'local'].includes(mode) ||
    !Array.isArray(claims) ||
    (claims.length > MAX_CLAIMS &&
      (status !== 'answer' || !hasExtendedSummaryClaims(claims))) ||
    (status === 'unknown') !== (claims.length === 0) ||
    !Array.isArray(citations) ||
    'summary' in result ||
    ('missing' in result &&
      (status !== 'partial' ||
        typeof result.missing !== 'string' ||
        !Object.hasOwn(missingDetails, result.missing)))
  )
    return null;

  const matches = new Map<string, Fact>();
  for (const claim of claims) {
    const fact = activeFacts.find(({ id }) => id === claim?.id);
    if (
      !fact ||
      matches.has(fact.id) ||
      claim.sourceId !== fact.sourceId ||
      claim.text !== fact.answer[locale] ||
      (fact.partial && status !== 'partial')
    )
      return null;
    matches.set(fact.id, fact);
  }
  const canonical = documentAnswer(
    [...matches.values()],
    status,
    mode,
    locale,
    version,
    result.missing,
  );
  if ('clarifyProject' in result) {
    const candidate = activeFacts.find(
      ({ id }) => id === result.clarifyProject,
    );
    if (
      !candidate ||
      mode !== 'local' ||
      status !== 'unknown' ||
      !sourceLink(candidate.sourceId, locale).href.startsWith('/projects/')
    )
      return null;
    canonical.clarifyProject = candidate.id;
  }
  if (
    citations.length !== canonical.sources.length ||
    !canonical.sources.every(
      ({ id, label, href }, index) =>
        citations[index]?.id === id &&
        citations[index].label === label &&
        citations[index].href === href,
    )
  )
    return null;
  return canonical;
}

export const catalogContent = JSON.stringify(data);
