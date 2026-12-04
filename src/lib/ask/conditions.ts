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

/** Cues match normalized text (lowercase, umlauts spelled out, no punctuation). */
export const CONDITIONS = {
  client: { new: side(NEW, 'client'), old: side(OLD, 'client') },
  server: { new: side(NEW, 'server'), old: side(OLD, 'server') },
  cache: {
    warm: /\b(?:warm\w*|cached|(?:with|mit) (?:a |einem )?cache)\b/,
    cold: /\b(?:cold|uncached|kalt\w*|(?:without|ohne) (?:a |einem )?cache|empty cache|leer\w* cache)\b/,
  },
} as const satisfies Record<string, Record<string, RegExp>>;

export type ConditionKey = keyof typeof CONDITIONS;
/** The conditions an amount was recorded under, by condition and value. */
export type Conditions = {
  [K in ConditionKey]?: keyof (typeof CONDITIONS)[K];
};

const KEYS = Object.keys(CONDITIONS) as ConditionKey[];

/** The conditions a normalized text names; one that names both values names none. */
export function namedConditions(text: string) {
  const found: Record<string, string> = {};
  for (const key of KEYS) {
    const values = Object.entries(CONDITIONS[key])
      .filter(([, cues]) => cues.test(text))
      .map(([value]) => value);
    if (values.length === 1) found[key] = values[0];
  }
  return found as Conditions;
}

/**
 * Whether an amount recorded under `recorded` answers a question that names
 * `asked`: every named condition must be recorded with the same value. A
 * question that names none matches any amount.
 */
export function conditionsMatch(asked: Conditions, recorded?: Conditions) {
  return KEYS.every(
    (key) => asked[key] === undefined || asked[key] === recorded?.[key],
  );
}
