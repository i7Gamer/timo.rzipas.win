// The closed set of relations a count can have. "Players" alone does not say
// whether a number is the couch co-op capacity, the active users or the
// purchases, and "tests" does not say passed or failed. Every reviewed amount
// names one metric; a question's cue words name the metrics it asks for.
import { normalize } from './catalog.ts';

export interface Metric {
  /** EN/DE cue words on normalized text that name this relation. */
  cues: RegExp;
  /** A question without any cue plainly asks for this relation ("how many cats"). */
  plain: boolean;
}

/** Cues match normalized text (lowercase, umlauts spelled out, no punctuation). */
export const METRICS = {
  // What a fact records
  'local-capacity': {
    cues: /\b(?:can(?: \w+){0,2} play|could(?: \w+){0,2} play|together|at once|simultaneous\w*|same time|couch|co ?op|gleichzeitig\w*|zusammen|lokal\w*|(?:koennen?|kann|koennte\w*)(?: \w+){0,3} spielen|spielen (?:koennen|kann))\b/,
    plain: false,
  },
  // A relation of its own: the couch capacity never answers an online question
  'online-capacity': {
    cues: /\b(?:online|internet|network\w*|netzwerk\w*|remote)\b/,
    plain: false,
  },
  'tests-passed': {
    cues: /\b(?:pass\w*|green|succeed\w*|bestand\w*|bestehen|erfolgreich\w*)\b/,
    plain: false,
  },
  'repeat-plays': {
    cues: /\b(?:repeat\w*|replay\w*|duplicate\w*|survive\w*|kept|wiederhol\w*|erhalten|bleiben|behalten\w*)\b/,
    plain: false,
  },
  'camera-angles': {
    cues: /\b(?:angles?|camera\w*|perspective\w*|perspektiv\w*|blickwinkel\w*|kamera\w*)\b/,
    plain: true,
  },
  'cats-owned': { cues: /(?!)/, plain: true },
  'projects-listed': { cues: /(?!)/, plain: true },
  'benchmark-users': {
    cues: /\b(?:users?|nutzer\w*|benutzer\w*)\b/,
    plain: false,
  },
  speedup: {
    cues: /\b(?:faster|schneller|speed\w*|percent|prozent|improv\w*|beschleunig\w*)\b/,
    plain: false,
  },
  // Relations no fact records: a question for one of these is never answered
  'active-users': {
    cues: /\b(?:active|aktiv\w*|monthly|daily|concurrent|registered|registrierte\w*|user base|nutzerbasis)\b/,
    plain: false,
  },
  purchases: {
    cues: /\b(?:bought|buy\w*|purchas\w*|sold|sell\w*|sales|downloads?|downloaded|copies|kopien|gekauft\w*|kauf\w*|verkauf\w*|verkauft\w*|heruntergeladen|runtergeladen)\b/,
    plain: false,
  },
  'tests-failed': {
    cues: /\b(?:fail\w*|broke\w*|fehlgeschlagen\w*|fehlschlag\w*|scheiter\w*|gescheitert\w*|fehler\w*)\b/,
    plain: false,
  },
  // Outcomes and play modes beside the recorded ones: asked together with a
  // recorded metric ("passed or skipped"), they leave the count partial
  'tests-skipped': {
    cues: /\b(?:skip\w*|uebersprung\w*|ausgelassen\w*)\b/,
    plain: false,
  },
  'competitive-play': {
    cues: /\b(?:against (?:one another|each other|another)|versus|vs|competitive\w*|gegeneinander|kompetitiv\w*|pvp)\b/,
    plain: false,
  },
} as const satisfies Record<string, Metric>;

export type MetricId = keyof typeof METRICS;
export const METRIC_IDS = Object.keys(METRICS) as MetricId[];

/** Words that negate the outcome or relation that follows them. */
const NEGATION = String.raw`(?:\w+n t|not|never|no longer|nicht|kein\w*|nie|niemals)`;
/** Words between a negation and the outcome it negates ("did not really pass"). */
const NEGATION_WINDOW = 3;
const POSITIVE = String.raw`(?:pass\w*|succeed\w*|green|bestand\w*|bestehen|erfolgreich\w*)`;
const NEGATIVE = String.raw`(?:fail\w*|fehlgeschlagen\w*|fehlschlag\w*|scheiter\w*|gescheitert\w*)`;
const NEGATED_OUTCOME = new RegExp(
  String.raw`\b${NEGATION}(?: \w+){0,${NEGATION_WINDOW}} (?:(${POSITIVE})|${NEGATIVE})\b`,
  'g',
);
/** Cues that name couch, same-screen play whatever else the question says. */
const LOCAL_EXPLICIT =
  /\b(?:couch|local\w*|lokal\w*|same screen|one screen|split screen|same device|selben (?:geraet|bildschirm)|co ?op)\b/;

/**
 * "did not pass" states the opposite outcome: the negated cue becomes its
 * counterpart, so a negation never leaves the positive cue standing.
 */
function resolveNegation(text: string) {
  return text.replace(NEGATED_OUTCOME, (_match, positive?: string) =>
    positive ? ' failed ' : ' passed ',
  );
}

/** Nouns a count of tests is stated with; such a count is never of players. */
const TEST_NOUN = /^(?:\w*tests?|cases?|checks?)$/;
/** "how many <noun>": the words right after the question word name what is counted. */
const COUNTED_WORDS = /\b(?:how (?:many|much)|wie ?viel\w*)((?: \w+){1,2})/;
/** Words a count of tests may be asked with, taken from the phrase "how many …". */
export const COUNTED_WINDOW = 2;

/** Whether the counted thing is tests: network or online then never make it a player count. */
function countsTests(text: string, counted?: string) {
  const phrase = counted ?? COUNTED_WORDS.exec(text)?.[1] ?? '';
  return phrase
    .split(' ')
    .filter(Boolean)
    .slice(0, COUNTED_WINDOW)
    .some((word) => TEST_NOUN.test(word));
}

/**
 * The metrics whose cue words appear in `text` (normalized). The counted
 * thing is classified first: network, online and couch cues refine a player
 * count only and never turn a test count into one.
 */
function cued(text: string, counted?: string) {
  const resolved = resolveNegation(text);
  const tests = countsTests(resolved, counted);
  const found = METRIC_IDS.filter(
    (id) =>
      METRICS[id].cues.test(resolved) &&
      !(tests && (id === 'online-capacity' || id === 'local-capacity')),
  );
  // An explicit "online" is no couch play, and "together" alone does not say so
  return found.includes('online-capacity') && !LOCAL_EXPLICIT.test(resolved)
    ? found.filter((id) => id !== 'local-capacity')
    : found;
}

/** The metrics a normalized question asks for; none for a plain question. */
export const askedMetrics = (text: string) => cued(text);

/**
 * The metrics a page text states, by its cue words. `counted` is the noun the
 * text counts when it is known (the words after a bound number).
 */
export function textMetrics(text: string, counted?: string) {
  return cued(normalize(text), counted);
}

/**
 * Whether a reviewed amount of metric `recorded` is the one a question asks
 * for: one of the cued metrics, or, for a question with no cue at all, a metric
 * that plainly needs none. An unrecorded metric never matches.
 */
export function answersMetric(
  asked: readonly MetricId[],
  recorded: MetricId | undefined,
) {
  if (!recorded) return false;
  return asked.length ? asked.includes(recorded) : METRICS[recorded].plain;
}

/** Whether a question that names no relation already asks for this metric. */
export const isPlain = (metric: MetricId) => METRICS[metric].plain;
