// The closed set of experiment conditions a reviewed amount can be recorded
// under. "Seven tests passed" holds for the new client against the old server,
// not for the reverse; "31–68% faster" holds for a warm cache, not a cold one.
// A question that names a condition is answered only by an amount that records
// the same one.

/** Words for an old / a new version of a side, EN and DE (single normalized words). */
const OLD = String.raw`(?:old|older|previous|legacy|archived|unchanged|alt\w*|aelter\w*|frueher\w*|archiviert\w*)`;
const NEW = String.raw`(?:new|newer|current|latest|updated|neu\w*|aktuell\w*)`;
const word = (cues: string) => new RegExp(String.raw`^${cues}$`);

/** The two roles a version binds to; the noun names the role. */
const ROLE_NOUN = /^(client|server)\w*$/;
/** Words before a role noun that can still carry its version ("old and new Tutto clients"). */
const ROLE_WINDOW = 4;
/** Words that end one role's phrase and open the other's ("… against an old server"). */
const ROLE_BREAKS = new Set(
  'against vs versus with mit gegen on auf to zu from von for fuer'.split(' '),
);

/** Words that switch a cache off, before or after the cache word. */
const OFF = String.raw`(?:without|ohne|no|kein\w*|disabled|off|cleared|flushed|empty|leer\w*|deaktiviert\w*|ausgeschaltet\w*|geleert\w*)`;
/** The cache itself, as noun or gerund ("cache", "caching", "Caching"). */
const CACHE = String.raw`cach(?:e|es|ed|ing)`;
/** Words allowed between a switch-off word and the cache ("turned off", "is"). */
const OFF_GAP = 2;

/** Cues match normalized text (lowercase, umlauts spelled out, no punctuation). */
export const CONDITIONS = {
  // Version words, matched per word and bound to a role by `namedConditions`
  client: { new: word(NEW), old: word(OLD) },
  server: { new: word(NEW), old: word(OLD) },
  cache: {
    // "with cache" is warm unless the cache is switched off right after it
    warm: new RegExp(
      String.raw`\b(?:warm\w*|cached|(?:with|mit) (?:a |einem )?${CACHE}(?!(?: \w+){0,1} ${OFF}\b))\b`,
    ),
    cold: new RegExp(
      String.raw`\b(?:cold|uncached|kalt\w*|${OFF}(?: \w+){0,${OFF_GAP}} ${CACHE}|${CACHE}(?: \w+){0,${OFF_GAP}} ${OFF})\b`,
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

/**
 * The versions bound to each role: the version words right before a role noun,
 * back to the previous role noun or a break word. "An old server with a new
 * client" and "old and new clients" bind each version to its own role.
 */
function roleVersions(words: readonly string[]) {
  const found: Record<'client' | 'server', Set<string>> = {
    client: new Set(),
    server: new Set(),
  };
  words.forEach((noun, index) => {
    const role = ROLE_NOUN.exec(noun)?.[1] as 'client' | 'server' | undefined;
    if (!role) return;
    for (let at = index - 1; at >= Math.max(0, index - ROLE_WINDOW); at--) {
      if (ROLE_NOUN.test(words[at]) || ROLE_BREAKS.has(words[at])) break;
      for (const [value, cues] of Object.entries(CONDITIONS[role]))
        if (cues.test(words[at])) found[role].add(value);
    }
  });
  return found;
}

/** The condition values a normalized text names; "warm and cold" names both. */
export function namedConditions(text: string) {
  const found: NamedConditions = {};
  const roles = roleVersions(text.split(' '));
  for (const key of KEYS) {
    const values =
      key === 'client' || key === 'server'
        ? Object.keys(CONDITIONS[key]).filter((value) => roles[key].has(value))
        : Object.entries(CONDITIONS[key])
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
