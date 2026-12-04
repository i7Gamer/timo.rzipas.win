import { namesUnboundProvider } from './provider-role.ts';
import { namesUnrecordedTechnology } from './technology-lexicon.ts';
import { facts, normalize, normalizeCoordinated, sources } from './catalog.ts';
import type { Fact } from './catalog.ts';
import { datesOnlyThePage, unrecordedDetail } from './recorded-details.ts';
import {
  contentWords,
  establishesRelation,
  eventFunctionWords,
  relationVerbs,
  sameWord,
  statesReason,
  invariantVocabulary,
  namesLookalikeOnly,
  namesUnrecordedScope,
  namesUnstatedAmount,
  supportedVocabulary,
  supportsRequest,
  unestablishedWords,
} from './requested-attribute.ts';

/**
 * The one evidence rule every route applies to its selection (deterministic,
 * model and browser fallback): an ID stays only if it supports a requested
 * clause, and the answer is complete only if every requested part is covered.
 * A project or topic that is merely named is never evidence by itself.
 */

/** A question that asks for a reason ("why", "the reason for", "aus welchem Grund"). */
const asksReason =
  /\b(?:why|warum|wieso|weshalb)\b|\breason\b|\b(?:aus welchem|was ist der) grund\b|\bgrund (?:fuer|dafuer)\b/;
/** A question that opens by asking how something was done ("how did", "wie hat"). */
const methodOpening = /^(?:how|wie)\b/;
/** A question that proposes one thing contains another ("does the hosting include backups"). */
const asksContainment =
  /(?:include|includes|contain|contains|enthaelt|enthalten|beinhaltet|beinhalten)/;
/**
 * Words that open a premise about order or cause ("after usability testing",
 * "because of feedback", "nach Nutzertests", "wegen Kundeninterviews"): what
 * follows must be recorded by the facts, in any question form.
 */
const sequenceMarkers = new Set(
  (
    'after before once following because due since nach nachdem vor bevor sobald ' +
    'wegen aufgrund dank weil'
  ).split(' '),
);
/**
 * Words that ask whether a claim was checked, certified or run without a
 * person: a fact must state them itself (stem match) to cover a question that
 * asks for them ("independently verified", "automatic failover").
 */
const qualifierWords = [
  ...'independent independently verified verify confirmed confirm audited certified external outside automatic automatically'.split(
    ' ',
  ),
  ...'subscriber subscribers subscription paid abonnent abonnenten abo unabhaengig ueberprueft geprueft bestaetigt zertifiziert extern externes automatisch automatischem'.split(
    ' ',
  ),
];

/** Words that only compare or join the parts of a question. */
const parts = new Set('and und sowie'.split(' '));
const connectives = new Set(
  'instead rather than statt anstatt sondern but aber also auch'.split(' '),
);
/** Words that name the subject: a source topic is never what a clause asks for. */
const subjectWords = new Set(
  Object.values(sources)
    .flatMap(({ topics }) => topics)
    .flatMap((topic) => normalize(topic).split(' ')),
);

/**
 * Whether the question names a qualifier ("automatic failover",
 * "independently verified", "for subscribers") that the facts do not state:
 * a matched subject does not support what no page records.
 */
function namesUnrecordedConcept(terms: string, ids: readonly string[]) {
  return unestablishedWords(terms, ids).some(
    (word) =>
      !subjectWords.has(word) &&
      qualifierWords.some((known) => sameWord(word, known)),
  );
}

/** Topic words too general to name a subject. */
const generalTopicWords = new Set('about ueber timo timos'.split(' '));

/** Whether the question names the fact's own subject ("this website", "Coilwatch"). */
function namesSubject(terms: string, fact: Fact) {
  const words = terms.split(' ');
  return sources[fact.sourceId].topics
    .flatMap((topic) => normalize(topic).split(' '))
    .filter(
      (word) => !eventFunctionWords.has(word) && !generalTopicWords.has(word),
    )
    .some((topic) => words.some((word) => sameWord(word, topic)));
}

/** The subject words of the facts' sources, without words too general to name one. */
function subjectTopicWords(factList: readonly Fact[]) {
  return factList
    .flatMap((fact) => sources[fact.sourceId].topics)
    .flatMap((topic) => normalize(topic).split(' '))
    .filter(
      (word) => !eventFunctionWords.has(word) && !generalTopicWords.has(word),
    );
}

/**
 * Whether a fact is about the subject a follow-up leans on: one of the facts
 * the previous turn presented, or a fact whose source shares a subject word
 * with them, or one the question itself names ("and at Stadler?"). A fact of
 * another subject never answers a back-reference ("it", "sie").
 */
export function staysOnSubject(
  question: string,
  fact: Fact,
  carried: readonly Fact[],
) {
  const subject = subjectTopicWords(carried);
  return (
    carried.some(({ id }) => id === fact.id) ||
    subjectTopicWords([fact]).some((word) =>
      subject.some((known) => sameWord(word, known)),
    ) ||
    namesSubject(normalize(question), fact)
  );
}

/** Whether the question asks why something is the case. */
export const asksWhy = (terms: string) => asksReason.test(terms);

/** The words that state what a fact records: its wording, aliases, facet and reasons. */
function recordedWords(fact: Fact) {
  return [
    fact.answer.en,
    fact.answer.de,
    fact.facet,
    ...fact.aliases,
    ...(fact.reasons ?? []),
  ].flatMap((text) => normalize(text).split(' '));
}

/** The words a question requests: its content words, without subject, relation and comparison words. */
function requestedClauseWords(terms: string) {
  return contentWords(terms, eventFunctionWords).filter(
    (word) =>
      !subjectWords.has(word) &&
      !connectives.has(word) &&
      ![...relationVerbs].some((verb) => sameWord(word, verb)) &&
      !/\d/.test(word),
  );
}

/**
 * The facts of a single-clause question that support what it requests. A fact
 * whose recorded words cover only part of what another selected fact covers
 * (the project's other facts, a page that merely names the project) is
 * dropped; facts that cover different words stay. Selected topics stay, and
 * a question none of the facts shares a word with keeps the facts of the
 * subject it names, or the whole selection when it names none.
 */
export function retainEvidence(
  question: string,
  matches: readonly Fact[],
  topics: ReadonlySet<string> = new Set(),
) {
  const requested = requestedClauseWords(normalize(question));
  const terms = normalize(question);
  const covers = matches.map((fact) => {
    const words = recordedWords(fact);
    return {
      fact,
      covered: new Set(
        requested.filter((word) =>
          words.some((known) => sameWord(word, known)),
        ),
      ),
    };
  });
  if (terms.split(' ').some((word) => parts.has(word))) return [...matches];
  if (!covers.some(({ covered }) => covered.size)) {
    const onSubject = matches.filter((fact) => namesSubject(terms, fact));
    return onSubject.length ? onSubject : [...matches];
  }
  return covers
    .filter(
      ({ fact, covered }) =>
        topics.has(fact.id) ||
        !covers.some(
          (other) =>
            other.covered.size > covered.size &&
            [...covered].every((word) => other.covered.has(word)),
        ),
    )
    .map(({ fact }) => fact);
}

/** The IDs of every fact that shares a source with one of the given facts. */
function idsOfSameSources(ids: readonly string[]) {
  const sourceIds = new Set(
    facts.filter(({ id }) => ids.includes(id)).map(({ sourceId }) => sourceId),
  );
  return facts
    .filter(({ sourceId }) => sourceIds.has(sourceId))
    .map(({ id }) => id);
}

/**
 * Whether the facts document the order a question presupposes ("after
 * usability testing"): every content word after a sequence marker must be one
 * the facts use. A general reason never covers an undocumented premise.
 */
function documentsPremise(terms: string, ids: readonly string[]) {
  const words = terms.split(' ');
  // "How did he keep the log intact after downtime?" asks for a method; the
  // condition after the marker is context, not a claim to confirm.
  if (!asksReason.test(terms) && methodOpening.test(terms)) return true;
  // A yes/no or statement may place the answer by a name its source records
  // elsewhere ("nach der FH Vorarlberg"); a reason may not.
  const vocabulary = [
    ...supportedVocabulary(
      asksReason.test(terms) ? ids : idsOfSameSources(ids),
    ),
  ];
  return words.every(
    (word, index) =>
      !sequenceMarkers.has(word) ||
      contentWords(words.slice(index + 1).join(' '), eventFunctionWords)
        .filter(
          (next) =>
            !/\d/.test(next) &&
            !connectives.has(next) &&
            !subjectWords.has(next),
        )
        .every((next) => vocabulary.some((known) => sameWord(next, known))),
  );
}

/**
 * Whether the retained facts cover every part the single question requests.
 * Completeness comes from this coverage, never from the selector's flag: a
 * reason needs a reviewed reason, a premise about order needs documenting
 * facts, a proposed relation ("include backups") must be established, and a
 * qualifier nothing records leaves the request uncovered. A selector that
 * flagged the pick incomplete also needs its requested detail and noun
 * stated. A selected topic stands for its reviewed facts, which carry no
 * reason of their own.
 */
export function coversRequest(
  question: string,
  ids: readonly string[],
  flagged = false,
  topicSelected = false,
) {
  const terms = normalize(question);
  const reason = asksReason.test(terms);
  return !(
    !documentsPremise(terms, ids) ||
    (reason && !topicSelected && !statesReason(terms, ids)) ||
    (!reason &&
      asksContainment.test(terms) &&
      !establishesRelation(terms, ids)) ||
    (!reason && namesUnrecordedConcept(terms, ids)) ||
    namesOnlyLookalike(question, ids) ||
    namesUnrecordedScope(normalizeCoordinated(question), [
      ...supportedVocabulary(idsOfSameSources(ids)),
    ]) ||
    namesUnrecordedTechnology(question, [
      ...supportedVocabulary(idsOfSameSources(ids)),
    ]) ||
    namesUnboundProvider(question, ids) ||
    datesOnlyThePage(terms, ids) ||
    namesUnstatedAmount(terms, ids) ||
    (flagged && (unrecordedDetail(terms, ids) || !supportsRequest(terms, ids)))
  );
}

/**
 * Whether the question's only support is a lookalike: a word the facts contain
 * only inside a longer word ("Cloud" in "Cloudflare"). Nothing is recorded
 * about it, so there is no supported part to keep and the answer is unknown.
 */
export function namesOnlyLookalike(question: string, ids: readonly string[]) {
  return namesLookalikeOnly(
    normalize(question),
    [...supportedVocabulary(ids)],
    [...invariantVocabulary(ids)],
  );
}

/**
 * Whether the facts cover what a keyword route cannot check by its keywords:
 * a reason is covered only by a reviewed reason (never by a fact that only says
 * how), and a premise about order only by facts that document it.
 */
export function coversReasonAndPremise(
  question: string,
  ids: readonly string[],
) {
  const terms = normalize(question);
  return (
    documentsPremise(terms, ids) &&
    (!asksReason.test(terms) || statesReason(terms, ids))
  );
}
