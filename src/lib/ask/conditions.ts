// The closed set of experiment conditions a reviewed amount can be recorded
// under. "Seven tests passed" holds for the new client against the old server,
// not for the reverse; "31–68% faster" holds for a warm cache, not a cold one.
// A question that names a condition is answered only by an amount that records
// the same one.

/** Words for an old / a new version of a side, EN and DE (single normalized words). */
const OLD = String.raw`(?:old|older|oldest|previous|legacy|archived|unchanged|alt(?:e[mnrs]?)?|aelter\w*|frueher\w*|archiviert\w*)`;
const NEW = String.raw`(?:new|newer|newest|current|latest|updated|neu(?:e[mnrs]?|ere\w*|est\w*)?|aktuell(?:e[mnrs]?)?)`;
const word = (cues: string) => new RegExp(String.raw`^${cues}$`);
const VERSIONS = { new: word(NEW), old: word(OLD) };

/** The two roles a version binds to; the noun names the role. */
const ROLE_NOUN = /^(client|server)\w*$/;
type Role = 'client' | 'server';
/** Words before a role noun that can still carry its version ("old and new Tutto clients"). */
const ROLE_WINDOW = 4;
/** Words that end one role's phrase and open the other's ("… against an old server"). */
const ROLE_BREAKS = new Set(
  'against vs versus with mit gegen on auf to zu from von for fuer'.split(' '),
);
/** Words that join two role nouns into one phrase ("client and server", "Client und der Server"). */
const ROLE_JOINS = new Set('and und'.split(' '));
const ROLE_DETERMINERS = new Set(
  'the a an der die das den dem ein einem einen einer'.split(' '),
);
/** Words between a role phrase and the version stated after it ("were both new"). */
const VERSION_LINKS = new Set(
  'was were is are be been waren war ist sind both sowohl beide beiden beides all alle also auch that which who der die das'.split(
    ' ',
  ),
);
/** Words that join two versions of one role ("new and old", "neu oder alt"). */
const VERSION_JOINS = new Set('and or und oder'.split(' '));
/** The German pair "als auch" that joins two versions ("sowohl neue als auch alte"). */
const VERSION_PAIR = ['als', 'auch'];
/** The value kept for a version word that binds to no role: no recorded amount holds it. */
export const UNBOUND = 'unbound';

/** Words that switch a cache off, before or after the cache word. */
const OFF = String.raw`(?:without|ohne|no|kein\w*|disabled|off|cleared|flushed|empty|leer\w*|deaktiviert\w*|ausgeschaltet\w*|geleert\w*)`;
/** The cache itself, as noun or gerund ("cache", "caching", "Caching"). */
const CACHE = String.raw`cach(?:e|es|ed|ing)`;
/** A failed cache lookup, EN and DE ("cache misses", "Cache-Fehlzugriffe"). */
const MISS = String.raw`(?:miss\w*|fehlzugriff\w*|fehltreffer\w*)`;
/** Words allowed between a switch-off word and the cache ("turned off", "is"). */
const OFF_GAP = 2;

/** Cues match normalized text (lowercase, umlauts spelled out, no punctuation). */
export const CONDITIONS = {
  // Version words, matched per word and bound to a role by `namedConditions`
  client: VERSIONS,
  server: VERSIONS,
  cache: {
    // "with cache" is warm unless the cache is switched off right after it
    warm: new RegExp(
      String.raw`\b(?:warm\w*|cached|(?:with|mit) (?:a |einem )?${CACHE}(?!(?: \w+){0,1} ${OFF}\b| ${MISS}\b))\b`,
    ),
    cold: new RegExp(
      String.raw`\b(?:cold|uncached|kalt\w*|${OFF}(?: \w+){0,${OFF_GAP}} ${CACHE}|${CACHE}(?: \w+){0,${OFF_GAP}} ${OFF})\b`,
    ),
    // A lookup that missed: its own condition, recorded on no amount
    miss: new RegExp(
      String.raw`\b(?:${CACHE} ${MISS}|fehlzugriff\w*|fehltreffer\w*)\b`,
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

const versionsOf = (text: string) =>
  Object.entries(VERSIONS)
    .filter(([, cues]) => cues.test(text))
    .map(([value]) => value);

/**
 * The versions bound to each role. A version binds to the role noun it stands
 * right before, back to the previous role noun or a break word ("an old server
 * with a new client"), or after a joined phrase ("both the client and the
 * server were new"). A version word no role claims is marked `unbound`.
 */
function roleVersions(words: readonly string[]) {
  const found: Record<Role, Set<string>> = {
    client: new Set(),
    server: new Set(),
  };
  const claimed = new Set<number>();
  const bind = (roles: readonly Role[], at: number) => {
    const values = versionsOf(words[at]);
    if (!values.length) return false;
    claimed.add(at);
    for (const role of roles)
      for (const value of values) found[role].add(value);
    return true;
  };
  const nouns = words.flatMap((noun, index) =>
    ROLE_NOUN.test(noun) ? [index] : [],
  );
  const joined = (from: number, to: number) => {
    const between = words.slice(from + 1, to);
    return (
      between.some((word) => ROLE_JOINS.has(word)) &&
      between.every(
        (word) => ROLE_JOINS.has(word) || ROLE_DETERMINERS.has(word),
      )
    );
  };
  let chain: Role[] = [];
  let chainPre: number[] = [];
  nouns.forEach((index, order) => {
    const role = ROLE_NOUN.exec(words[index])![1] as Role;
    const previous = nouns[order - 1];
    const joins = previous !== undefined && joined(previous, index);
    if (!joins) {
      chain = [];
      chainPre = [];
    }
    chain.push(role);
    const own: number[] = [];
    for (let at = index - 1; at >= Math.max(0, index - ROLE_WINDOW); at--) {
      if (
        ROLE_NOUN.test(words[at]) ||
        ROLE_BREAKS.has(words[at]) ||
        claimed.has(at)
      )
        break;
      if (versionsOf(words[at]).length) own.push(at);
    }
    // "a new client and server": the second noun shares the first one's version
    if (!own.length && joins) own.push(...chainPre);
    if (own.length) chainPre = own;
    own.forEach((at) => bind([role], at));
    const next = nouns[order + 1];
    if (next !== undefined && joined(index, next)) return;
    // The phrase is complete: a version stated after it applies to all of it
    let after = index + 1;
    while (VERSION_LINKS.has(words[after])) after++;
    if (after >= words.length || !bind(chain, after)) return;
    // "both new and old": every joined version binds to the same phrase
    const nextNoun = nouns[order + 1];
    let last = after;
    for (;;) {
      const join = last + 1;
      const pair = VERSION_PAIR.every(
        (word, step) => words[join + step] === word,
      );
      const at = pair ? join + VERSION_PAIR.length : join + 1;
      if (!pair && !VERSION_JOINS.has(words[join])) return;
      if (!versionsOf(words[at] ?? '').length) return;
      // A version right before the next role noun qualifies that noun instead
      const leads =
        nextNoun !== undefined &&
        nextNoun - at <= ROLE_WINDOW &&
        !words.slice(at + 1, nextNoun).some((word) => ROLE_BREAKS.has(word));
      if (leads) return;
      bind(chain, at);
      last = at;
    }
  });
  const named = nouns.map((index) => ROLE_NOUN.exec(words[index])![1] as Role);
  words.forEach((text, at) => {
    if (claimed.has(at) || !versionsOf(text).length) return;
    for (const role of named) if (!found[role].size) found[role].add(UNBOUND);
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
        ? [...Object.keys(CONDITIONS[key]), UNBOUND].filter((value) =>
            roles[key].has(value),
          )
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
