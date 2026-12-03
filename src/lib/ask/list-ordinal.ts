import { facts, normalize } from './catalog.ts';

/** Projects the CV list names, with the words that name them in a question. */
const LISTED_PROJECTS = ['Hearthcoil', 'SpotifyTracker', 'MySpeed', 'Tutto'];
/** Ordinal words, in the order they pick from a list; "last" picks the final entry. */
const ORDINALS: Record<'en' | 'de', string[]> = {
  en: ['first', 'second', 'third', 'fourth'],
  de: ['erste', 'zweite', 'dritte', 'vierte'],
};
const LAST: Record<'en' | 'de', string> = { en: 'last', de: 'letzte' };
const ASK_ABOUT: Record<'en' | 'de', string> = {
  en: 'Tell me about ',
  de: 'Erzähl mir von ',
};
/** What may precede the ordinal in a pick: "tell me about", "und", "was ist mit dem". */
const PICK_LEAD = String.raw`(?:(?:and |und )?(?:(?:please |bitte )?(?:tell me (?:more )?about|what about|how about|show me|talk about|erzaehl mir (?:mehr )?(?:vom|von|ueber)|was ist mit|wie ist es mit|zeig mir)|and|und) )?(?:(?:the|dem|der|das|den|vom|von dem) )?`;
/** The whole question picks an entry; an ordinal inside a longer question ("built first") never does. */
const ORDINAL_REQUEST = new RegExp(
  String.raw`^${PICK_LEAD}(?:(${[...ORDINALS.en, LAST.en].join('|')})|(${[...ORDINALS.de, LAST.de].join('|')})[nsmr]?)(?: (?:one|project|projekt|item|entry|eintrag))?$`,
);

/** The catalogue fact that is the CV project inventory. */
const LIST_FACT_ID = 'cv-projects';

/**
 * The projects a turn displayed as a list, in display order: those of the
 * catalogue's inventory fact when the turn presented it. Fewer than two named
 * projects is no list. The order comes from the catalogue, never from text a
 * client sends.
 */
export function listedProjects(claimIds: readonly string[]) {
  const inventory = facts.find(({ id }) => id === LIST_FACT_ID);
  if (!inventory || !claimIds.includes(LIST_FACT_ID)) return [];
  const text = normalize(inventory.answer.en);
  return LISTED_PROJECTS.map((name) => ({
    name,
    at: text.indexOf(normalize(name)),
  }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ name }) => name);
}

/**
 * A question that picks one entry of the displayed list ("Tell me about the
 * first one", "Erzähl mir vom ersten"), restated as a question about that
 * project; null when it is no such pick.
 */
export function resolveListOrdinal(
  question: string,
  list: readonly string[],
): string | null {
  const picked = ORDINAL_REQUEST.exec(normalize(question));
  if (!picked || list.length < 2) return null;
  const locale = picked[1] ? 'en' : 'de';
  const word = picked[1] ?? picked[2];
  const index =
    word === LAST[locale] ? list.length - 1 : ORDINALS[locale].indexOf(word);
  const name = list[index];
  return name ? ASK_ABOUT[locale] + name : null;
}
