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
} as const satisfies Record<string, Metric>;

export type MetricId = keyof typeof METRICS;
export const METRIC_IDS = Object.keys(METRICS) as MetricId[];

/** The metrics whose cue words appear in `text` (normalized). */
function cued(text: string) {
  return METRIC_IDS.filter((id) => METRICS[id].cues.test(text));
}

/** The metrics a normalized question asks for; none for a plain question. */
export const askedMetrics = cued;

/** The metrics a page text states, by its cue words. */
export function textMetrics(text: string) {
  return cued(normalize(text));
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
