import { facts, normalize, sources } from './catalog.ts';

/**
 * Positive support for what a question requests, for reviewed routes that
 * match on keywords: a route that recognises the subject ("SpotifyTracker
 * Compare view benchmark") must not answer a question about an attribute its
 * fact does not record ("Which statistical test …?").
 */

/** A request for an amount, which only a stated number answers. */
const asksAmount =
  /\b(?:how (?:much|many)|wie (?:viel\w*|hoch)|was kostet\w*|cost\w*|price\w*|preis\w*|\w*kost(?:et|ete|en)\w*)\b/;
const statesNumber = /\d/;
/** Words naming a price, which the facts must state like any other noun. */
const priceWord = /^(?:cost\w*|price\w*|preis\w*|\w*kost(?:et|ete|en)\w*)$/;

/** Opening words before the requested noun: "what is the", "wie lautet der". */
const opening =
  /^(?:what|which|welche[rsnm]?|wie (?:lautete|lautet|hiess|heisst)|was (?:ist|war))(?: (?:is|was|are|were|s|ist|war|waren|sind))?(?: (?:the|a|an|der|die|das|den|dem|des|ein|eine|einen))? /;
/** A "how" question, which requests a manner, relation or amount. */
const howOpening = /^(?:how|wie) /;
/** Words that link the requested noun to the noun it belongs to. */
const link = new Set('of von des der'.split(' '));
/** Qualifiers that narrow the requested noun without changing it. */
const qualifiers =
  /^(?:exact|precise|full|complete|official|genaue?\w*|exakte?\w*|vollstaendige?\w*|offizielle?\w*)$/;
const articles = new Set(
  'the a an der die das den dem des ein eine'.split(' '),
);
/** Words that end the requested noun phrase. */
const stop = new Set(
  (
    'to in at on by with from for and or s did does do is was were are has have had can ' +
    'could would will should he she his her it its they their you your we timo timos ' +
    'ist war waren sind hat hatte haben kann konnte wird wurde wurden er sie es sein ' +
    'seine seiner seinem seinen seines bei an mit fuer im am und oder zu'
  ).split(' '),
);
/**
 * Function words a "how" question carries besides what it requests:
 * auxiliaries, pronouns, prepositions, amounts, and light or linking verbs
 * ("get … working", "zum Laufen bringen", "stay compatible"), and words that
 * only point at the published text ("tell apart from their published descriptions").
 */
const functionWords = new Set([
  ...stop,
  ...articles,
  ...(
    'how wie much many viel viele vielen hoch be been being werden worden ' +
    'this these that those there them diese dieser dieses diesem diesen dort ' +
    'of about after before during once when while into via then than me him ' +
    'von ueber nach vor waehrend beim vom zum zur aus um als dann wenn nachdem ' +
    'ihn ihm ihr ihre ihren man gab gibt get got gets make made bekommen gemacht ' +
    'bring brought bringen gebracht stay stays remain remains bleibt bleiben blieb ' +
    'tell apart published documented recorded described description descriptions ' +
    'veroeffentlicht veroeffentlichte dokumentiert beschrieben beschreibung beschreibungen'
  ).split(' '),
]);
/**
 * Words a detail question ("When was …?") carries besides the event it asks
 * about: question and detail words, and verbs that only say an event
 * happened ("take place", "stattfinden").
 */
const eventFunctionWords = new Set([
  ...functionWords,
  ...(
    'what which who when where why wann wo warum wer was welche welcher ' +
    'welches welchen year month date day jahr monat datum tag long lange ' +
    'since until seit bis take took taken place happen happened happens ' +
    'fand finden statt stattfinden stattgefunden'
  ).split(' '),
]);
/** At most this many nouns form one requested phrase. */
const MAX_PHRASE_WORDS = 2;

/** The nouns of a "what/which" request and each phrase it belongs to. */
function phraseWords(rest: string) {
  const words: string[] = [];
  let phrase = 0;
  for (const word of rest.split(' ')) {
    if (link.has(word) && phrase) {
      phrase = 0;
      continue;
    }
    if ((articles.has(word) || qualifiers.test(word)) && !phrase) continue;
    if (!word || stop.has(word) || phrase === MAX_PHRASE_WORDS) break;
    words.push(word);
    phrase++;
  }
  return words;
}

const contentWords = (terms: string, skip: ReadonlySet<string>) =>
  terms.split(' ').filter((word) => word && !skip.has(word));

/**
 * The words the question requests: the noun phrase after "what/which" ("the
 * title of the introduction"), every content word of a "how" question ("how
 * were the notifications encrypted"), and any price it names.
 */
function requestedWords(terms: string) {
  const what = opening.exec(terms);
  const words = what
    ? phraseWords(terms.slice(what[0].length))
    : howOpening.test(terms)
      ? contentWords(terms, functionWords)
      : [];
  const prices = terms.split(' ').filter((word) => priceWord.test(word));
  return [...new Set([...words, ...prices])];
}

/** Inflection endings, longest first, that `stem` removes. */
const ENDINGS = ['ing', 'ed', 'es', 'en', 'et', 's', 'e', 'n'];
/** A stem keeps at least this many letters. */
const MIN_STEM = 3;
/** A shorter stem matches a longer word by prefix from this length on. */
const MIN_PREFIX = 5;
/** German participles ("gehostet", "gebaut") drop their "ge" prefix. */
const participle = /^ge\w{4,}(?:t|en)$/;

function stem(word: string) {
  const base = participle.test(word) ? word.slice(2) : word;
  const ending = ENDINGS.find(
    (end) => base.endsWith(end) && base.length - end.length >= MIN_STEM,
  );
  return ending ? base.slice(0, -ending.length) : base;
}

/**
 * Whether two words are forms of one word: the same stem ("hosted",
 * "hostet"), or a long stem that begins the other ("sortieren",
 * "Sortierung").
 */
function sameWord(a: string, b: string) {
  const [short, long] = [stem(a), stem(b)].sort((x, y) => x.length - y.length);
  return (
    long.startsWith(short) &&
    (short.length === long.length || short.length >= MIN_PREFIX)
  );
}

/** Words the facts record, with their aliases, facets and source topics. */
function supportedVocabulary(ids: readonly string[]) {
  const entries = facts.filter(({ id }) => ids.includes(id));
  return new Set(
    entries
      .flatMap(({ answer, aliases, facet, sourceId }) => [
        answer.en,
        answer.de,
        facet,
        ...aliases,
        ...sources[sourceId].topics,
      ])
      .flatMap((text) => normalize(text).split(' ')),
  );
}

/** A question word anywhere in the question: it asks for a detail, not yes/no. */
const whWord =
  /\b(?:what|which|who|when|where|why|how|wie|welch\w*|wer|wann|warum)\b/;
/** Words that introduce a platform, place or capability a yes/no asks about. */
const qualifierMarkers = new Set(
  'on across in at per auf support supports unterstuetzt unterstuetzen'.split(
    ' ',
  ),
);
/** Words after a marker that belong to its qualifier. */
const QUALIFIER_WORDS = 3;

/**
 * Whether the question names a qualifier ("on an iPhone", "across multiple
 * regions", "support multi-region hosting") whose words the facts never use.
 * A matched subject does not support such a proposition.
 */
export function namesUnsupportedQualifier(
  terms: string,
  vocabulary: readonly string[],
) {
  const words = terms.split(' ');
  return words.some(
    (word, index) =>
      qualifierMarkers.has(word) &&
      contentWords(
        words.slice(index + 1, index + 1 + QUALIFIER_WORDS).join(' '),
        eventFunctionWords,
      ).some((next) => !vocabulary.some((known) => sameWord(next, known))),
  );
}

/**
 * Whether the facts support what the question requests: a stated number for
 * an amount, and every requested noun in their wording or among the nouns
 * the route itself answers (`requests`). A question that names
 * no requested noun ("How is this website hosted?") asks about the subject the
 * route already recognised.
 */
export function supportsRequest(
  terms: string,
  ids: readonly string[],
  requests: readonly string[] = [],
) {
  const answers = facts
    .filter(({ id }) => ids.includes(id))
    .flatMap(({ answer }) => [answer.en, answer.de]);
  if (
    asksAmount.test(terms) &&
    !answers.some((text) => statesNumber.test(text))
  )
    return false;
  const vocabulary = [...supportedVocabulary(ids), ...requests];
  const requested = requestedWords(terms);
  // A question that requests a noun is judged by that noun; a yes/no
  // question has only its qualifier to check.
  return requested.length
    ? requested.every((word) =>
        vocabulary.some((known) => sameWord(word, known)),
      )
    : whWord.test(terms) || !namesUnsupportedQualifier(terms, vocabulary);
}

/**
 * Whether the facts name the event a detail question asks about ("when was
 * the document viewer deployed?"): every content word is in their wording.
 * A question that names no event ("When was that?") refers to the subject
 * already in scope.
 */
export function namesEvent(terms: string, ids: readonly string[]) {
  const vocabulary = [...supportedVocabulary(ids)];
  return contentWords(terms, eventFunctionWords).every((word) =>
    vocabulary.some((known) => sameWord(word, known)),
  );
}
