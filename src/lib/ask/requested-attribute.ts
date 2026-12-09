import { facts, normalize, sources, type Fact } from './catalog.ts';
import { conditionsMatch, namedConditions } from './conditions.ts';
import {
  answersMetric,
  askedMetrics,
  COUNTED_WINDOW,
  isPlain,
  textMetrics,
} from './metrics.ts';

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
/** A short phrase before the question word: "in the browser, which …", "tell me how …". */
const fronted = /^(?:\w+ ){1,4}(?=(?:what|which|welche[rsnm]?|how|wie) )/;
/** A "how" question, which requests a manner, relation or amount. */
const howOpening = /^(?:how|wie) /;
/** Words that link the requested noun to the noun it belongs to. */
const link = new Set('of von des der'.split(' '));
/** Qualifiers that narrow the requested noun without changing it. */
const qualifiers =
  /^(?:exact|precise|full|complete|official|genaue?\w*|exakte?\w*|vollstaendige?\w*|offizielle?\w*)$/;
const articles = new Set(
  'the a an der die das den dem des ein eine einen einem einer eines'.split(
    ' ',
  ),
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
    'work works working worked funktioniert funktionieren ' +
    'tell apart published documented recorded described description descriptions ' +
    'veroeffentlicht veroeffentlichte dokumentiert beschrieben beschreibung beschreibungen'
  ).split(' '),
]);
/**
 * Words a detail question ("When was …?") carries besides the event it asks
 * about: question and detail words, and verbs that only say an event
 * happened ("take place", "stattfinden").
 */
export const eventFunctionWords = new Set([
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

export const contentWords = (terms: string, skip: ReadonlySet<string>) =>
  terms.split(' ').filter((word) => word && !skip.has(word));

/**
 * The words the question requests: the noun phrase after "what/which" ("the
 * title of the introduction"), every content word of a "how" question ("how
 * were the notifications encrypted"), and any price it names.
 */
function requestedWords(terms: string) {
  const lead = fronted.exec(terms)?.[0].length ?? 0;
  const what = opening.exec(terms.slice(lead));
  const words = what
    ? phraseWords(terms.slice(lead + what[0].length))
    : howOpening.test(terms.slice(lead))
      ? contentWords(terms.slice(lead), functionWords)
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
/**
 * A recorded word that merely begins the question's word counts as that word
 * ("Klassenwebsite" names the recorded "Klasse"), but a recorded word that
 * extends the question's word by more than this many letters is another word:
 * "cloud" is not "Cloudflare".
 */
const MAX_PREFIX_TAIL = 3;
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
 * "Sortierung"). The question may extend a recorded word ("Klassenwebsite"
 * for "Klasse"), a recorded word only barely extends the question's.
 */
export function sameWord(asked: string, recorded: string) {
  const [question, known] = [stem(asked), stem(recorded)];
  if (question === known) return true;
  if (question.startsWith(known)) return known.length >= MIN_PREFIX;
  return (
    known.startsWith(question) &&
    question.length >= MIN_PREFIX &&
    known.length - question.length <= MAX_PREFIX_TAIL
  );
}

/** Words the facts record, with their aliases, facets and source topics. */
export function supportedVocabulary(ids: readonly string[]) {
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

/**
 * Words both language versions of a fact spell identically ("Cloudflare",
 * "iperf3"): names, which another language never translates. A German compound
 * that extends a word ("Sommerpraktika") differs between the versions.
 */
export function invariantVocabulary(ids: readonly string[]) {
  const words = (text: string) => new Set(normalize(text).split(' '));
  return new Set(
    facts
      .filter(({ id }) => ids.includes(id))
      .flatMap(({ answer }) => {
        const german = words(answer.de);
        return [...words(answer.en)].filter((word) => german.has(word));
      }),
  );
}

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
 * Whether a question word appears in the facts only as the start of a longer
 * word ("cloud" in "Cloudflare"). That is another word, not evidence for the
 * one asked about. Only a name can be that other word (`names`): a longer
 * German compound of the word is the same word again.
 */
export function namesLookalikeOnly(
  terms: string,
  vocabulary: readonly string[],
  names: readonly string[] = vocabulary,
) {
  return contentWords(terms, eventFunctionWords).some((word) => {
    const base = stem(word);
    return (
      base.length >= MIN_PREFIX &&
      !vocabulary.some((known) => sameWord(word, known)) &&
      names.some((known) => stem(known).startsWith(base))
    );
  });
}

/** Single words that join two scopes: "Python and Rust", "Python sowie Rust". */
const JOINING_WORDS = new Set('and und or oder sowie plus'.split(' '));
/**
 * Everything that joins two scopes, including multiword forms ("as well as",
 * "together with") and "alongside"/"neben". Symbols and commas become "and"
 * before this runs (normalizeCoordinated).
 */
const CONJUNCTIONS =
  'and|und|or|oder|sowie|plus|as well as|alongside|along with|together with|besides|neben|zusammen mit';
const coordination = new RegExp(String.raw` (?:${CONJUNCTIONS}) `);
/** A scope word with the words coordinated to it ("Python and Rust"). */
const COORDINATED_NAME = String.raw`\w+(?: \w+)?`;
const COORDINATED = String.raw`${COORDINATED_NAME}(?: (?:${CONJUNCTIONS}) ${COORDINATED_NAME})*`;
/** The most words after a skill marker that can still name technologies, and the longest name. */
const MAX_LIST_WORDS = 8;
const MAX_NAME_WORDS = 3;
const TECHNOLOGY_LIST = String.raw`\w+(?: \w+){0,${MAX_LIST_WORDS - 1}}`;

/** Words that follow a technology and say how, not which ("Python daily"). */
const trailingModifiers = new Set(
  (
    'daily regularly often frequently professionally extensively ' +
    'taeglich regelmaessig oft haeufig beruflich ausgiebig'
  ).split(' '),
);

/**
 * The technologies a phrase after a skill marker names, one obligation each:
 * "python and spring boot at stadler" names ["python"] and ["spring", "boot"].
 * A name ends at its first function word; the list goes on after the next
 * joining word ("rust at abacus and go").
 */
function technologyObligations(phrase: string) {
  return phrase
    .split(coordination)
    .map((segment) => {
      const words = segment.split(' ');
      const start = words.findIndex((word) => !JOINING_WORDS.has(word));
      const name = words.slice(Math.max(start, 0));
      const end = name.findIndex(
        (word) => eventFunctionWords.has(word) || trailingModifiers.has(word),
      );
      return (end < 0 ? name : name.slice(0, end)).slice(0, MAX_NAME_WORDS);
    })
    .filter((name) => name.length > 0);
}

/** Participles after which the scope follows: "built with Rust", "written in Rust". */
const scopeParticiple =
  'built|written|developed|coded|programmed|implemented|based';
/** German participles that follow their scope: "mit Rust gebaut", "in Rust geschriebene". */
const trailingParticiple = String.raw`gebaut\w*|gearbeitet\w*|gecodet\w*|genutzt\w*|geschrieben\w*|entwickelt\w*|programmiert\w*|umgesetzt\w*|basier\w*`;
const scopeAfterParticiple = new RegExp(
  String.raw`\b(?:${scopeParticiple}) (?:(?:with|in|on|using|around) )?(${TECHNOLOGY_LIST})`,
  'g',
);
const scopeBeforeParticiple = new RegExp(
  String.raw`\b(?:mit|in|auf) (${COORDINATED}) (?:${trailingParticiple})\b`,
  'g',
);
/** "for schools", "für Schulen": a scope that only an existence or capability question names. */
const scopeAfterFor =
  /\b(?:for|fuer) (?:(?:the|a|an|die|den|der|das|eine?|einen?|alle) )?(\w+)/g;
const asksExistence =
  /\b(?:is|are|was|were|do|does|did|can|could|have|has|there|support\w*|offer\w*|provide\w*|ist|sind|gibt|hat|haben|kann|koennen|bietet|unterstuetz\w*|existier\w*)\b/;
/**
 * Skill wording that names its subject ("experience with Rust", "worked with
 * Rust", "write Rust", "Erfahrung mit Rust"): the named technology is a
 * qualifier that only a fact stating it can cover.
 */
const scopeAfterSkill = new RegExp(
  String.raw`\b(?:(?:experience|background|skills?|knowledge|expertise|worked|work|working|used|using|use|familiar|proficient|fluent|comfortable|skilled|experienced) (?:with|in|of|using) |(?:wrote|write|writes|coded?|programmed?) (?:in|with) |(?:erfahrung|erfahrungen|kenntnisse|hintergrund|expertise|vertraut|bewandert|fit) (?:mit|in|von) |sich (?:\w+ )?(?:aus )?(?:mit|in) )(${TECHNOLOGY_LIST})`,
  'g',
);
/**
 * "write Rust", "code Rust at Stadler": the object of a writing verb names a
 * technology only when a preposition or the end of the question follows it, so
 * "write every single chapter" names none.
 */
const scopeAfterWrite =
  /\b(?:wrote|write|writes|coded?|programmed?) (\w+)(?= (?:code|at|for|in|on|bei|fuer)\b|$)/g;
/**
 * Audience, suitability and use-context words ("in the classroom", "for kids",
 * "für Familien", "suitable", "im Unterricht"): they scope a request
 * wherever they stand, with or without a preposition, so a fact about the subject alone never covers them.
 */
const audienceWord =
  /\b(?:classrooms?|class|students?|pupils?|teachers?|educators?|unterricht\w*|schueler\w*|schulklasse\w*|klassenzimmer\w*|lehrer\w*|lehrkraefte|lehrkraft|kids?|child|children|kinder\w*|kindgerecht\w*|jugendliche\w*|teenagers?|famil(?:y|ies|ie|ien)|suitable|suitability|geeignet\w*|age appropriate|age range|age groups?|ages|alters\w+)\b/g;
/**
 * An age or life stage, worded as a number or spelled out in any form ("7-year-old", "seven
 * year olds", "aged 7", "siebenjähriger", "mit 8 Jahren", "ab welchem Alter"):
 * it names a quantity of years or the word age itself, never a fixed list of
 * audience nouns.
 */
const agePhrase =
  /\b(?:\w+[ -]years?[ -]olds?|\w+ years old|\w*jaehrig\w*|preschool\w*|toddlers?|infants?|babies|baby|kleinkind\w*|vorschul\w*|kindergart\w*|aged|ages?|alter|\w+ jahre alt|(?:ab|mit|bis|unter|ueber) (?:\w+ ){0,2}jahren?(?! \w*erfahrung))\b/;
/** Words a fact uses when it records an age or age range. */
const AGE_WORDS = ['age', 'alter'];

/**
 * Whether the question names an age ("Could a 7-year-old play …?") that the
 * facts never record. Age is a claim of its own: a fact about who or how many
 * can play says nothing about how old they may be.
 */
export function namesUnrecordedAge(
  terms: string,
  vocabulary: readonly string[],
) {
  return (
    agePhrase.test(terms) &&
    !vocabulary.some((known) => AGE_WORDS.some((age) => sameWord(age, known)))
  );
}

/** Words after a scope marker that open an example, not a scope. */
const exampleWords = new Set('example instance beispiel'.split(' '));

/**
 * Whether the question scopes its request ("built with Rust", "mit Rust
 * gebaut", "multiplayer modes for schools") to a word the facts never use.
 * The scope is part of the request: facts about the subject alone leave it
 * unanswered, so the answer may state only what is documented.
 */
export function namesUnrecordedScope(
  terms: string,
  vocabulary: readonly string[],
) {
  const obligations = [
    ...[
      ...terms.matchAll(scopeAfterParticiple),
      ...terms.matchAll(scopeAfterSkill),
    ].flatMap((match) => technologyObligations(match[1])),
    ...[
      ...terms.matchAll(scopeBeforeParticiple),
      ...(asksExistence.test(terms) ? terms.matchAll(scopeAfterFor) : []),
      ...terms.matchAll(scopeAfterWrite),
      ...terms.matchAll(audienceWord),
    ].flatMap((match) =>
      (match[1] ?? match[0])
        .split(coordination)
        .map((scope) => scope.split(' ')),
    ),
  ];
  // A multiword name ("flask restx") is recorded only when all its words are:
  // the parent tool alone leaves the specific one unstated.
  if (namesUnrecordedAge(terms, vocabulary)) return true;
  return obligations.some((name) => {
    const named = name.filter(
      (word) =>
        !eventFunctionWords.has(word) &&
        !exampleWords.has(word) &&
        !statesNumber.test(word),
    );
    return (
      named.length > 0 &&
      !named.every((word) => vocabulary.some((known) => sameWord(word, known)))
    );
  });
}

/** Number words (English and German) a count of repetitions can be spelled with. */
const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
  dutzend: 12,
  hundred: 100,
  hundert: 100,
  einhundert: 100,
  thousand: 1000,
  tausend: 1000,
  eintausend: 1000,
  ein: 1,
  eins: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fuenf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  elf: 11,
  zwoelf: 12,
};
const numberWord = Object.keys(NUMBER_WORDS).join('|');
const TWICE = 2;
const ONCE = 1;
/** "once a week" counts as a run; "once" before these words is a conjunction ("once a document is pending"). */
const onceInterval = String.raw`(?= a (?:day|week|month|hour|night|year))`;
const conjunctionObject = String.raw`(?:a|an|the|it|this|that|he|she|they|we|you|i|his|her|its|their|my|your)\b`;
/** "ten times", "10x", "zehnmal", "10 Mal", "twice", "einmal": how often. */
const repetition = new RegExp(
  String.raw`\b(?:(\d+|${numberWord})(?: times|x|[ -]?mal)|(twice|zweimal|once${onceInterval}|once(?! ${conjunctionObject})|einmal))\b`,
  'g',
);
/**
 * A question for what someone can do ("what can the user do …", "was kann
 * der Nutzer tun"): "once"/"einmal" there is a condition, not a count of runs.
 */
const actionQuestion =
  /\b(?:what|how) (?:can|could|should|must|does|do) (?:\w+ ){0,2}do\b|\bwas (?:kann|koennte|soll|muss)(?: \w+){0,2} tun\b/;
/** A single run, which an action question uses as a condition ("einmal" also spells ein + mal). */
const WEAK_COUNT = /^(?:once|einmal|ein mal)$/;

/** The counts ("ten times", "zehnmal") a normalized text states. */
function repetitions(text: string, actionAsked = false) {
  return [...text.matchAll(repetition)]
    .filter(([text]) => !(actionAsked && WEAK_COUNT.test(text)))
    .map(([, amount, word]) =>
      word
        ? /^(?:twice|zweimal)$/.test(word)
          ? TWICE
          : ONCE
        : (NUMBER_WORDS[amount] ?? Number(amount)),
    );
}

/** Words that state how regularly something happens, by the interval they name. */
const FREQUENCIES: Readonly<Record<string, RegExp>> = {
  night:
    /\b(?:nightly|overnight|(?:every|each) night|nachts|naechtlich\w*|jede[rn]? nacht)\b/,
  day: /\b(?:daily|(?:every|each) day|taeglich\w*|jeden tag)\b/,
  week: /\b(?:weekly|(?:every|each) week|woechentlich\w*|jede woche)\b/,
  hour: /\b(?:hourly|(?:every|each) hour|stuendlich\w*|jede stunde)\b/,
  month: /\b(?:monthly|(?:every|each) month|monatlich\w*|jeden monat)\b/,
};

/**
 * Whether the question names how often something happened ("ran ten times",
 * "nightly backups") and the facts never state that count or interval. A
 * matched subject does not support a measure its facts do not record.
 */
export function namesUnsupportedMeasure(terms: string, ids: readonly string[]) {
  const recorded = facts
    .filter(({ id }) => ids.includes(id))
    .flatMap(({ answer }) => [answer.en, answer.de])
    .map(normalize)
    .join(' ');
  const recordedCounts = repetitions(recorded);
  return (
    repetitions(terms, actionQuestion.test(terms)).some(
      (count) => !recordedCounts.includes(count),
    ) ||
    Object.values(FREQUENCIES).some(
      (interval) => interval.test(terms) && !interval.test(recorded),
    )
  );
}

/** "how many reviewed nouns": the words a count question counts, up to its verb. */
const countedPhrase = /\b(?:how (?:many|much)|wie ?viel\w*)((?: \w+)*)/;
/** Words that end the counted noun phrase, besides the shared stop words. */
const countEnd = new Set(
  'must may might shall need needs muss muessen soll sollen darf duerfen koennen koennte kommen passen'.split(
    ' ',
  ),
);
/** Units of an amount that is a price. */
const PRICE_UNITS =
  /^(?:euros?|eur|usd|dollars?|chf|price\w*|cost\w*|preis\w*|kosten)$/;

/** The words a question counts ("reports" in "how many reports did he write"). */
function countedNouns(terms: string) {
  const phrase = countedPhrase.exec(terms)?.[1] ?? '';
  const words = phrase.split(' ').filter(Boolean);
  const end = words.findIndex((word) => stop.has(word) || countEnd.has(word));
  return end < 0 ? words : words.slice(0, end);
}

/** Words around a bound number in which its relation ("passed", "at once") must be stated. */
const METRIC_CUE_WINDOW = 4;
/** Words that may sit between a number and the noun it counts ("three genuine repeat plays"). */
const MAX_COUNT_GAP = 2;
/** Number words that double as articles ("one of", "ein Spiel"): they count nothing alone. */
const ARTICLE_NUMBER_WORDS = new Set(['one', 'ein', 'eins']);
/** Units a measure ("32 GB") is stated in; a "how much" question asks for one. */
const MEASURE_UNIT =
  /^(?:[kmgt]b|[mg]hz|[mg]bit|[mg]bps|watts?|ms|percent|prozent)$/;
/** A "how much" question, unlike "how many", asks for a measure of a thing. */
const asksMeasure = /\b(?:how much|wie viel)(?!e)/;
/** A year is a date, never a count. */
const YEAR = /^(?:19|20)\d{2}$/;
const WHOLE_NUMBER = /^\d+$/;

/** The value a normalized word states as a count, if it is a number. */
function countValue(word: string) {
  if (ARTICLE_NUMBER_WORDS.has(word) || YEAR.test(word)) return undefined;
  return WHOLE_NUMBER.test(word) ? Number(word) : NUMBER_WORDS[word];
}

/** Whether the question asks how many, how much or what something costs. */
export function asksCount(terms: string) {
  return (
    countedPhrase.test(terms) ||
    (/^(?:what|was)\b/.test(terms) &&
      terms.split(' ').some((word) => priceWord.test(word)))
  );
}

/**
 * Whether a page text states the count the question asks for: a number that
 * directly qualifies the counted noun, with at most `MAX_COUNT_GAP` words
 * between them. Years, versions and numbers of other things never qualify;
 * neither does a question without a counted noun or a text that counts it
 * two ways.
 */
export function textBindsCount(terms: string, text: string) {
  const priced = terms.split(' ').some((word) => priceWord.test(word));
  const nouns = priced ? [] : countedNouns(terms);
  if (!priced && !nouns.length) return false;
  const asked = askedMetrics(terms);
  const words = normalize(text).split(' ');
  const isCount = (word: string) => countValue(word) !== undefined;
  const counts = new Set<number>();
  words.forEach((word, index) => {
    const value = countValue(word);
    if (value === undefined) return;
    const following = words.slice(index + 1, index + 2 + MAX_COUNT_GAP);
    // A page's label row ("Memory 32 GB") names the noun before the measure.
    const measured =
      asksMeasure.test(terms) && MEASURE_UNIT.test(words[index + 1] ?? '');
    const at = following.findIndex((next) =>
      priced
        ? PRICE_UNITS.test(next)
        : nouns.some((noun) => sameWord(noun, next)),
    );
    if (!measured && at < 0) return;
    // The relation the question asks for ("failed", "at once") must be stated
    // right around this number, or the count may be of something else.
    // Another number ends the window: its cue words belong to it.
    const previous = words.slice(0, index).findLastIndex(isCount);
    const next = words.findIndex((word, at) => at > index && isCount(word));
    const start = Math.max(previous + 1, index - METRIC_CUE_WINDOW);
    const end = Math.min(
      next < 0 ? words.length : next,
      index + 2 + Math.max(at, 0) + METRIC_CUE_WINDOW,
    );
    const counted = following.slice(0, COUNTED_WINDOW).join(' ');
    const stated = (from: number, to: number) =>
      textMetrics(words.slice(from, to).join(' '), counted);
    // A cue after the noun belongs to this count; one before it only if none follows.
    const after = stated(index + 1, end);
    const near = after.length ? after : stated(start, index);
    // Neither may the count carry a relation the question did not ask for
    // ("at once on the couch" for a total, "online" for a couch count).
    const asksIt = asked.every((metric) => near.includes(metric));
    const adds = near.every(
      (metric) => asked.includes(metric) || isPlain(metric),
    );
    // Nor may it be recorded under other conditions than the question names.
    const underConditions = conditionsMatch(
      namedConditions(terms),
      namedConditions(
        words.slice(previous + 1, next < 0 ? words.length : next).join(' '),
      ),
    );
    if (asksIt && adds && underConditions) counts.add(value);
  });
  return counts.size === 1;
}

/**
 * Whether a cited fact states the amount the question asks for: a reviewed
 * amount whose unit is the counted noun (or a price unit for a cost question).
 * A year, version, ratio or any other number never qualifies; neither does a
 * question that names no counted noun, or cited facts that count it
 * differently, since the binding is then ambiguous.
 */
export function statesRequestedAmount(
  terms: string,
  ids: readonly string[],
  catalogue: readonly Pick<Fact, 'id' | 'amounts'>[] = facts,
) {
  const priced = terms.split(' ').some((word) => priceWord.test(word));
  const nouns = priced ? [] : countedNouns(terms);
  if (!priced && !nouns.length) return false;
  const asked = askedMetrics(terms);
  const conditions = namedConditions(terms);
  const counted = catalogue
    .filter(({ id }) => ids.includes(id))
    .flatMap(({ amounts = [] }) => amounts)
    .filter(({ unit }) =>
      unit.some((word) =>
        priced
          ? PRICE_UNITS.test(word)
          : nouns.some((noun) => sameWord(noun, word)),
      ),
    )
    // A condition the question names must be the one the amount records.
    .filter((amount) => conditionsMatch(conditions, amount.conditions));
  // Every relation the question names must be one a cited amount records.
  if (!asked.every((metric) => counted.some((it) => it.metric === metric)))
    return false;
  const counts = new Set(
    counted
      .filter(({ metric }) => answersMetric(asked, metric))
      .map(({ count }) => JSON.stringify(count)),
  );
  return counts.size === 1;
}

/**
 * Whether the question asks for an amount ("how many people can play it?")
 * that no cited fact states for the counted thing. The subject matches, so
 * the facts stay useful, but the count itself is unknown.
 */
export function namesUnstatedAmount(terms: string, ids: readonly string[]) {
  return asksAmount.test(terms) && !statesRequestedAmount(terms, ids);
}

/**
 * Whether the facts support what the question requests: a stated number for
 * an amount, and every requested noun in their wording or among the nouns
 * the route itself answers (`requests`). A question that names no requested
 * noun ("How is this website hosted?") asks about the subject the route
 * already recognised.
 */
export function supportsRequest(
  terms: string,
  ids: readonly string[],
  requests: readonly string[] = [],
) {
  if (namesUnsupportedMeasure(terms, ids) || namesUnstatedAmount(terms, ids))
    return false;
  const vocabulary = [...supportedVocabulary(ids), ...requests];
  const requested = requestedWords(terms);
  // A question that requests a noun ("which language …") is judged by that
  // noun; every other form (yes/no, why, who, when, how) by its qualifier.
  return requested.length
    ? requested.every((word) =>
        vocabulary.some((known) => sameWord(word, known)),
      )
    : !namesUnsupportedQualifier(terms, vocabulary);
}

/**
 * Words that open a prepositional phrase naming a place or owner, not a
 * relation. "for"/"für" is none: its object is a qualifier ("for
 * subscribers") the facts must state.
 */
const placeMarkers = new Set('in on at of von im am bei'.split(' '));

/** The question without its prepositional phrases ("in the browser", "von Timos Bachelorarbeit"). */
function withoutPlaces(terms: string) {
  const kept: string[] = [];
  let open = false;
  for (const word of terms.split(' ')) {
    if (placeMarkers.has(word)) open = true;
    // The place is the first content word after its marker.
    else if (open && !eventFunctionWords.has(word)) open = false;
    else if (!open) kept.push(word);
  }
  return kept.join(' ');
}

/** Verbs that only link a subject to the object a yes/no question asks about. */
export const relationVerbs = new Set(
  (
    'include includes included including contain contains have has offer offers support supports ' +
    'provide provides use uses used does enthaelt enthalten hat haben bietet ' +
    'nutzt verwendet gibt unterstuetzt unterstuetzen besitzt auf mit ohne wird werden wurde wurden ' +
    'seiner seine eigener eigenen my mine mein meine meinen'
  ).split(' '),
);

/**
 * Whether a yes/no question names a predicate or object ("include backups",
 * "independently verified") that neither the facts nor the route's declared
 * `relations` ever use. A keyword route recognises its subject only; it
 * establishes the relations it was reviewed for and nothing else.
 */
export function namesUnestablishedRelation(
  terms: string,
  ids: readonly string[],
  relations: readonly string[] = [],
) {
  return unestablishedWords(terms, ids, relations).length > 0;
}

/** The words of a question's relation or predicate that neither the facts nor the route use. */
export function unestablishedWords(
  terms: string,
  ids: readonly string[],
  relations: readonly string[] = [],
) {
  const vocabulary = [...supportedVocabulary(ids), ...relations];
  // The requested noun is judged by `supportsRequest`; the rest of the
  // question ("… that require a subscription") is its relation, judged here.
  // Qualifiers and places ("of the thesis", "in the browser") are not.
  const requested = requestedWords(terms);
  const words = requested.length
    ? withoutPlaces(
        terms.slice(fronted.exec(terms)?.[0].length ?? 0).replace(opening, ''),
      )
    : terms;
  return contentWords(words, eventFunctionWords).filter(
    (word) =>
      ![...relationVerbs].some((verb) => sameWord(word, verb)) &&
      !statesNumber.test(word) &&
      !qualifiers.test(word) &&
      // "wurde … geschrieben" restates the requested attribute (the language).
      !(requested.length && participle.test(word)) &&
      !requested.some((noun) => sameWord(word, noun)) &&
      !vocabulary.some((known) => sameWord(word, known)),
  );
}

/**
 * Whether a keyword route establishes what the question requests: the facts
 * support it (`supportsRequest`) and its premise ("include backups", "require
 * a subscription", "independently verified") is among the relations the route
 * was reviewed for, whatever the question form (yes/no, why, how, who).
 */
export function establishesRelation(
  terms: string,
  ids: readonly string[],
  relations: readonly string[] = [],
) {
  return (
    supportsRequest(terms, ids, relations) &&
    !namesUnestablishedRelation(terms, ids, relations)
  );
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

/**
 * Whether a detail question names no event at all ("When was that?", "Wann
 * war das?"): only the page or fact already in scope could answer it.
 */
export function namesNoEvent(terms: string) {
  return !contentWords(terms, eventFunctionWords).filter(
    (word) => !referringWords.has(word) && !/^(?:19|20)\d{2}$/.test(word),
  ).length;
}

/**
 * Words of a follow-up that only point back at the subject in scope or ask
 * when it was done ("the project", "finished", "entstand", "fertig"): they
 * name no event of their own.
 */
const referringWords = new Set(
  (
    'project projects projekt projekte finished finish completed done ' +
    'entstand entstanden fertig fertiggestellt abgeschlossen'
  ).split(' '),
);

/**
 * Whether a why question asks for a reason a fact states: the question names
 * a choice the fact was reviewed to give the reason for (`Fact.reasons`).
 * Facts without reviewed reasons never qualify, so "why does X include Y"
 * still needs the relation itself.
 */
export function statesReason(terms: string, ids: readonly string[]) {
  return facts.some(
    ({ id, reasons }) =>
      ids.includes(id) &&
      (reasons ?? []).some((choice) => terms.includes(normalize(choice))),
  );
}
