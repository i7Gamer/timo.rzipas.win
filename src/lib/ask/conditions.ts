// The closed set of experiment conditions a reviewed amount can be recorded
// under. "Seven tests passed" holds for the new client against the old server,
// not for the reverse; "31–68% faster" holds for a warm cache, not a cold one.
// A question that names a condition is answered only by an amount that records
// the same one.

/** Words for an old / a new version of a side, EN and DE (normalized text). */
const OLD = String.raw`(?:old|older|previous|legacy|archived|unchanged|alt\w*|aelter\w*|frueher\w*|archiviert\w*)`;
const NEW = String.raw`(?:new|newer|current|latest|updated|neu\w*|aktuell\w*)`;

/** A version word, at most one word, then the side it describes. */
const side = (version: string, name: string) =>
  new RegExp(String.raw`\b${version}(?: \w+)? ${name}\w*\b`);

/** Words that switch a cache off. */
const OFF = String.raw`(?:disabled|off|cleared|flushed|deaktiviert\w*|ausgeschaltet\w*|geleert\w*)`;

/** Cues match normalized text (lowercase, umlauts spelled out, no punctuation). */
export const CONDITIONS = {
  client: { new: side(NEW, 'client'), old: side(OLD, 'client') },
  server: { new: side(NEW, 'server'), old: side(OLD, 'server') },
  cache: {
    warm: new RegExp(
      String.raw`\b(?:warm\w*|cached|(?:with|mit) (?:a |einem )?cache(?! ${OFF}))\b`,
    ),
    cold: new RegExp(
      String.raw`\b(?:cold|uncached|kalt\w*|(?:without|ohne|no|kein\w*) (?:a |einen? )?cache|empty cache|leer\w* cache|cache ${OFF}|${OFF} cache)\b`,
    ),
  },
  // What the number was measured on: a benchmark run, not the live site
  environment: {
    benchmark: /\b(?:benchmark\w*|offline|read only|schreibgeschuetzt\w*)\b/,
    production:
      /\b(?:production|real world|produktiv\w*|produktion\w*|echtbetrieb|live (?:site|system|server|traffic|page|load|environment|seite|betrieb))\b/,
  },
} as const satisfies Record<string, Record<string, RegExp>>;

export type ConditionKey = keyof typeof CONDITIONS;
/** The conditions an amount was recorded under, by condition and value. */
export type Conditions = {
  [K in ConditionKey]?: keyof (typeof CONDITIONS)[K];
};
/** Every value of a condition that a text names, each kept separately. */
export type NamedConditions = { [K in ConditionKey]?: string[] };

const KEYS = Object.keys(CONDITIONS) as ConditionKey[];

/** The condition values a normalized text names; "warm and cold" names both. */
export function namedConditions(text: string) {
  const found: NamedConditions = {};
  for (const key of KEYS) {
    const values = Object.entries(CONDITIONS[key])
      .filter(([, cues]) => cues.test(text))
      .map(([value]) => value);
    if (values.length) found[key] = values;
  }
  return found;
}

/**
 * Whether an amount recorded under `recorded` answers a question that names
 * `asked`: each named value must be recorded. An amount holds one value per
 * condition, so a question for two values of one condition is never covered
 * whole. A question that names none matches any amount.
 */
export function conditionsMatch(
  asked: NamedConditions,
  recorded?: Conditions | NamedConditions,
) {
  return KEYS.every((key) => {
    const held = [recorded?.[key] ?? []].flat() as string[];
    return (asked[key] ?? []).every((value) => held.includes(value));
  });
}
