import { normalize } from './catalog.ts';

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
const ORDINAL_REQUEST = new RegExp(
  String.raw`\b(?:(${[...ORDINALS.en, LAST.en].join('|')})|(${[...ORDINALS.de, LAST.de].join('|')})[nsmr]?)(?: (?:one|project|projekt|item|entry|eintrag))?$`,
);

/**
 * The projects the previous answer listed, in the order it displayed them.
 * Fewer than two named projects is no list.
 */
function listedProjects(answer: string) {
  const text = normalize(answer);
  return LISTED_PROJECTS.map((name) => ({
    name,
    at: text.indexOf(normalize(name)),
  }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ name }) => name);
}

/**
 * A question that picks one entry of the list the previous answer displayed
 * ("Tell me about the first one", "Erzähl mir vom ersten"), restated as a
 * question about that project; null when it is no such pick.
 */
export function resolveListOrdinal(
  question: string,
  history: readonly { answer: string }[],
): string | null {
  const previous = history.at(-1);
  const picked = ORDINAL_REQUEST.exec(normalize(question));
  const list = previous ? listedProjects(previous.answer) : [];
  if (!picked || list.length < 2) return null;
  const locale = picked[1] ? 'en' : 'de';
  const word = picked[1] ?? picked[2];
  const index =
    word === LAST[locale] ? list.length - 1 : ORDINALS[locale].indexOf(word);
  const name = list[index];
  return name ? ASK_ABOUT[locale] + name : null;
}
