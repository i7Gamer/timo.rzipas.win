import { facts, normalize, normalizeCoordinated } from './catalog.ts';
import {
  eventFunctionWords,
  supportedVocabulary,
} from './requested-attribute.ts';
import { technologiesNamed } from './technology-lexicon.ts';

/**
 * A provider question ("Is Discogs the genre provider?", "Liefert React die
 * Speedtests?") is complete only if the cited evidence names that provider in
 * the requested role: the name and the role stand in the same clause of a cited fact (or the
 * role is the fact's facet). An
 * unsupported provider, or a known one in another role (React is the
 * frontend, not the speed-test engine), leaves the request uncovered.
 */

/** Words that make a question ask who or what provides something. */
const PROVIDER_CUE = new RegExp(
  [
    String.raw`\b(?:provid\w*|suppl(?:y|ies|ier)|anbieter|lieferant|liefert|liefern|stellt|bereitgestellt|engine)\b`,
    // "get X from Y", "X come from Y"
    String.raw`\b(?:get|gets|got|getting|take|takes|taken|come|comes|came|coming|derive[sd]?|obtain\w*|fetch\w*|pull\w*|sourced?)\b.*\b(?:from|via|through)\b`,
    // "bezieht X von Y", "X kommen aus Y"
    String.raw`\b(?:bezieht|beziehen|bezogen|kommen|kommt|stammen|stammt|holt|holen|erhaelt|erhalten|bekommt|bekommen)\b.*\b(?:von|aus|bei|via|ueber)\b`,
  ].join('|'),
);

/** A requested role and the words that evidence it in a fact. */
interface Role {
  asked: RegExp;
  recorded: RegExp;
}
const ROLES: readonly Role[] = [
  { asked: /\bgenres?\b/, recorded: /\bgenres?\b/ },
  {
    asked: /\bspeed ?tests?\b|\bspeedtests?\b|\bgeschwindigkeitstests?\b/,
    recorded: /\btest|\bmessung/,
  },
  { asked: /\bfront ?ends?\b/, recorded: /\bfront ?ends?\b/ },
  { asked: /\bback ?ends?\b/, recorded: /\bback ?ends?\b/ },
  {
    asked: /\bdatabases?\b|\bdatenbank(?:en)?\b/,
    recorded: /\bdatabases?\b|\bdatenbank/,
  },
];

/** Where one statement of a fact ends: its role must stand beside the name. */
const CLAUSE_BREAK = /\.(?=\s|$)|[;:]| and | und | but | aber /;

/** Capitalised words that are cue, role or subject nouns, not providers. */
const NOT_PROVIDERS = new Set(
  (
    'anbieter lieferant genre genres speedtest speedtests frontend backend ' +
    'datenbank datenbanken dienst service engine api messung messungen ' +
    'timo'
  ).split(' '),
);
/** A capitalised word, with the dots and plus signs of names like Last.fm. */
const CAPITALISED = /\p{Lu}[\p{L}\p{N}]*(?:[.+#][\p{L}\p{N}]+)*/gu;

/**
 * The words a provider slot opens with ("is discogs the provider", "from
 * discogs", "liefert discogs"): only there may a name no fact states stand
 * without a capital. Elsewhere an unknown lowercase word is plain prose
 * ("actually").
 */
const PROVIDER_SLOT_OPENING = new Set(
  (
    'is are does do did ist sind from through via by von ueber aus bei ' +
    'liefert liefern bezieht beziehen nutzt'
  ).split(' '),
);
/** Words that continue a list of providers ("from last.fm and discogs"). */
const LIST_JOINERS = new Set('and or und oder'.split(' '));
/** How many words a provider name spans back to its slot opening ("spotify connect"). */
const NAME_WORDS = 3;

/**
 * Whether the word at `index` stands in a provider slot: directly after an
 * opening word, or after a joiner that continues a list begun by one.
 */
function inProviderSlot(words: readonly string[], index: number) {
  const previous = words[index - 1] ?? '';
  if (PROVIDER_SLOT_OPENING.has(previous)) return true;
  return (
    LIST_JOINERS.has(previous) &&
    words
      .slice(Math.max(0, index - 1 - NAME_WORDS), index - 1)
      .some((word) => PROVIDER_SLOT_OPENING.has(word))
  );
}
/** Where a coordinated request splits into one provider-and-role clause each. */
const CLAUSE_JOIN = /\b(?:and|und|als auch)\b|,/;

/** Lowercase words a provider question carries besides the names it asks about. */
const PROVIDER_FUNCTION_WORDS = new Set([
  ...eventFunctionWords,
  ...(
    'both beide beides sowohl auch either provide provides provided providing ' +
    'provider providers supply supplies supplier liefert liefern lieferant ' +
    'stellt bereit bereitgestellt anbieter genre genres speedtest speedtests ' +
    'geschwindigkeitstest messung messungen test tests speed front back end ' +
    'frontend backend database databases datenbank datenbanken dienst service ' +
    'engine api use used uses does did ist sind actually really often more ' +
    'also just only eigentlich wirklich tatsaechlich oft mehr noch auch nur'
  ).split(' '),
]);

/** Every word any reviewed fact states; a name outside it is unrecorded. */
const catalogWords = new Set(supportedVocabulary(facts.map(({ id }) => id)));

/**
 * The names the reviewed answers capitalise inside a sentence ("Last.fm",
 * "Spotify Connect"), as normalised phrases: a question may write them in
 * lowercase.
 */
const catalogNames = new Set(
  facts.flatMap(({ answer }) =>
    answer.en
      .split(/(?<=[.!?])\s+/)
      .flatMap((sentence) => [...sentence.matchAll(CAPITALISED)].slice(1))
      .map(({ 0: name }) => normalize(name)),
  ),
);

/** The names a question puts forward as providers, as normalised phrases. */
function candidates(question: string) {
  const names = new Set<string>(
    technologiesNamed(question).map(({ name }) => normalize(name)),
  );
  // Consecutive capitalised words are one name ("Spotify Connect"); the first
  // word of the question is capitalised by position and says nothing.
  const matches = [...question.matchAll(CAPITALISED)].filter(
    ({ index }) => index > 0 && /\S/.test(question.slice(0, index)),
  );
  let run: string[] = [];
  const flush = () => {
    const phrase = normalize(run.join(' '));
    if (phrase && !NOT_PROVIDERS.has(phrase)) names.add(phrase);
    run = [];
  };
  let end = -1;
  for (const { 0: word, index } of matches) {
    if (run.length > 0 && !/^ $/.test(question.slice(end, index))) flush();
    run.push(word.replace(/'s$/, ''));
    end = index + word.length;
  }
  flush();
  // The same names in lowercase, and words no fact has ever stated ("discogs").
  const terms = ` ${normalizeCoordinated(question)} `;
  for (const name of catalogNames)
    if (terms.includes(` ${name} `) && !NOT_PROVIDERS.has(name))
      names.add(name);
  const words = terms.trim().split(' ');
  words.forEach((word, index) => {
    if (
      word.length > 1 &&
      inProviderSlot(words, index) &&
      !catalogWords.has(word) &&
      !PROVIDER_FUNCTION_WORDS.has(word)
    )
      names.add(word);
  });
  // "SpotifyTracker's" is a possessive subject, never the provider asked for;
  // a name inside a longer one ("Spotify" in "Spotify Connect") is its part.
  const all = [...names].filter(
    (name) => !name.split(' ').every((word) => NOT_PROVIDERS.has(word)),
  );
  return all.filter(
    (name) =>
      !all.some(
        (other) => other !== name && ` ${other} `.includes(` ${name} `),
      ),
  );
}

/** The providers and roles one clause of the question puts together. */
interface Request {
  names: string[];
  roles: Role[];
}

/**
 * The provider-and-role pairs a question asks about. "React the frontend and
 * Express the backend" are two requests; "React the frontend and the backend"
 * is one provider in two roles, because a clause without a name continues the
 * one before it. A clause without a role takes the next one's.
 */
function requests(question: string, names: readonly string[]) {
  const clauses = question
    .split(CLAUSE_JOIN)
    .map((text) => {
      const terms = normalize(text);
      return {
        names: names.filter((name) => ` ${terms} `.includes(` ${name} `)),
        roles: ROLES.filter(({ asked }) => asked.test(terms)),
      };
    })
    .filter((clause) => clause.names.length + clause.roles.length > 0);
  const all = ROLES.filter(({ asked }) => asked.test(normalize(question)));
  return clauses.map(({ names, roles }, index): Request => {
    const before = clauses.slice(0, index).findLast((c) => c.names.length > 0);
    const after = clauses.slice(index + 1).find((c) => c.roles.length > 0);
    return {
      names: names.length > 0 ? names : (before?.names ?? []),
      roles: roles.length > 0 ? roles : (after?.roles ?? all),
    };
  });
}

/**
 * Whether a provider question names a provider that no cited fact records in
 * the role it is asked to fill. A provider is bound to the role of its own
 * clause, or to every role it is asked to fill together. Questions without a
 * provider cue or a known role are not provider questions here.
 */
export function namesUnboundProvider(question: string, ids: readonly string[]) {
  const terms = normalize(question);
  if (!PROVIDER_CUE.test(terms)) return false;
  if (!ROLES.some(({ asked }) => asked.test(terms))) return false;
  const cited = facts
    .filter(({ id }) => ids.includes(id))
    .flatMap((fact) => {
      const facet = normalize(fact.facet);
      return [fact.answer.en, fact.answer.de].flatMap((answer) =>
        answer
          .split(CLAUSE_BREAK)
          .map((clause) => ({ clause: normalize(clause), facet })),
      );
    });
  // The project a fact is about opens its answer ("MySpeed is written in ...")
  // and is the subject asked about, not a provider.
  const subjects = new Set(
    facts
      .filter(({ id }) => ids.includes(id))
      .flatMap((fact) => [fact.answer.en, fact.answer.de])
      .map((answer) => normalize(answer).split(' ')[0]),
  );
  const named = candidates(question).filter((name) => !subjects.has(name));
  return requests(question, named).some(({ names, roles }) =>
    names.some((name) =>
      roles.some(
        ({ recorded }) =>
          !cited.some(
            ({ clause, facet }) =>
              ` ${clause} `.includes(` ${name} `) &&
              (recorded.test(clause) || recorded.test(facet)),
          ),
      ),
    ),
  );
}
