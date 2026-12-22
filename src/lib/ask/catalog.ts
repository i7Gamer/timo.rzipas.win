import data from '../../data/ask/facts.json' with { type: 'json' };
import type { Locale } from '../../i18n';

export type SourceId = keyof typeof data.sources;
export interface Fact {
  id: string;
  /** Where the text is published, most relevant first. */
  sourceIds: readonly SourceId[];
  /** The reviewed text a visitor sees. The model never writes its own. */
  answer: Record<Locale, string>;
  /** The published fields the text rests on; pinned by catalog.test.ts. */
  evidence: readonly string[];
}
/** A ready-made question whose answer needs no model. */
export interface Topic {
  id: string;
  question: Record<Locale, string>;
  factIds: readonly string[];
}

export const facts = data.facts as readonly Fact[];
export const factIds: readonly string[] = facts.map(({ id }) => id);
export const sources = data.sources;
export const topics: readonly Topic[] = data.topics;
export const catalogContent = JSON.stringify(data);

export const PET_SOURCE_PATH = '/ask-pets.txt';
export const MAX_FACTS = 3;
export const MAX_QUESTION = 500;
/** Longer than the gateway's queue wait and model deadline together. */
export const CLIENT_TIMEOUT = 10_000;

/** Whether a question is longer than the gateway accepts, in code points. */
export function exceedsQuestionLimit(question: string) {
  return [...question].length > MAX_QUESTION;
}

const byId = new Map(facts.map((fact) => [fact.id, fact]));
export const factById = (id: string) => byId.get(id);

export function sourceLink(id: SourceId, locale: Locale) {
  const { href, label } = sources[id];
  return {
    id,
    label: label[locale],
    href: typeof href === 'string' ? href : href[locale],
  };
}

/** Facts in the order shown, with every source cited once, at its last use. */
export function withCitations(ids: readonly string[]) {
  const shown = ids.map((id) => byId.get(id)!);
  return shown.map(({ answer, sourceIds }, index) => ({
    answer,
    sourceIds: sourceIds.filter(
      (source) =>
        !shown
          .slice(index + 1)
          .some((later) => later.sourceIds.includes(source)),
    ),
  }));
}

export function isPortfolioPageHref(href: string) {
  return /^\/(?:[a-z0-9-]+\/)*(?:#[a-z0-9-]+)?$/i.test(href);
}

/** `related`: the facts are the closest there is, but not the answer. */
export type AnswerStatus = 'answer' | 'partial' | 'related' | 'unknown';
/** What the gateway sends: which reviewed facts answer, never their text. */
export interface AskResult {
  status: AnswerStatus;
  factIds: string[];
  corpusVersion: string;
}

/** Known fact IDs, unique, at most MAX_FACTS. */
export function isFactIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_FACTS &&
    new Set(value).size === value.length &&
    value.every((id) => typeof id === 'string' && byId.has(id))
  );
}

/** A gateway reply checked against this page's own catalogue, or null. */
export function validateResult(
  value: unknown,
  version: string,
): AskResult | null {
  if (!value || typeof value !== 'object') return null;
  const { status, factIds, corpusVersion } = value as AskResult;
  if (
    corpusVersion !== version ||
    !['answer', 'partial', 'related', 'unknown'].includes(status) ||
    !isFactIds(factIds) ||
    (status === 'unknown') !== (factIds.length === 0)
  )
    return null;
  return { status, factIds, corpusVersion };
}

/** One earlier turn, sent so "it" and "there" can be resolved. */
export interface ChatTurn {
  question: string;
  factIds: string[];
}
/** Follow-ups refer to the last few turns; more would only slow the model. */
export const MAX_HISTORY_TURNS = 4;

export function isChatHistory(value: unknown): value is ChatTurn[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_HISTORY_TURNS &&
    value.every((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false;
      const { question, factIds, ...extra } = entry as ChatTurn;
      return (
        Object.keys(extra).length === 0 &&
        typeof question === 'string' &&
        question.trim().length > 0 &&
        question.isWellFormed() &&
        !exceedsQuestionLimit(question) &&
        isFactIds(factIds)
      );
    })
  );
}

/** Lowercase words without accents or punctuation, for comparing questions. */
export function normalize(text: string) {
  return text
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll(/[äöü]/g, (letter) => ({ ä: 'ae', ö: 'oe', ü: 'ue' })[letter]!)
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The topic whose question was typed or clicked, in either language. */
export function topicFor(question: string) {
  const text = normalize(question);
  return topics.find(({ question: { en, de } }) =>
    [en, de].some((known) => normalize(known) === text),
  );
}
