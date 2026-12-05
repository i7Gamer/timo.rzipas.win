import { facts, normalize, sourceLink, sources } from './catalog.ts';
import { MAX_TURN_CLAIMS } from './history.ts';
import {
  lastSubstantiveTurn,
  refersBack,
  subjectChange,
  type ChatTurn,
} from './history.ts';
import { listedProjects, resolveListOrdinal } from './list-ordinal.ts';

export { listedProjects } from './list-ordinal.ts';

/**
 * What a question does with the subject of the conversation:
 * - `pick`: it picks an entry of the list the previous turn displayed;
 *   `question` restates it about that entry.
 * - `same`: it leans on the previous turn ("And that?", "und 2016?"). Its
 *   `claimIds` are the facts that turn presented, `subject` the topics those
 *   facts belong to (the previous question when it presented none) and `scope`
 *   the same with that question added. A year-only follow-up carries
 *   `restated`, the previous question asked for the new year.
 * - `switch`: it explicitly leaves the subject ("New topic: …").
 * - `none`: nothing is carried, because the question is independent or no
 *   substantive turn came before it.
 */
export type TurnResolution =
  | { kind: 'pick'; question: string }
  | {
      kind: 'same';
      claimIds: readonly string[];
      subject: string;
      scope: string;
      restated?: string;
    }
  | { kind: 'switch' }
  | { kind: 'none' };

/** "2016", "und 2016", "and in 2016", "und im Jahr 2016": a bare year. */
const YEAR_ONLY =
  /^(?:(?:and|und|what about|how about|was ist mit) )?(?:(?:in|im|seit|since|von|ab) )?(?:(?:the )?(?:year|jahr) )?((?:19|20)\d{2})$/;
const YEAR = /\b(?:19|20)\d{2}\b/g;

/** The previous question asked again for another year. */
function askedForYear(previous: string, year: string) {
  const years = previous.match(YEAR);
  if (!years) return `${previous} ${year}`;
  const at = previous.lastIndexOf(years.at(-1)!);
  return (
    previous.slice(0, at) + year + previous.slice(at + years.at(-1)!.length)
  );
}

/** The ids of every fact the history presented. */
export function shownFactIds(history: readonly ChatTurn[]) {
  return new Set(history.flatMap(({ claimIds }) => claimIds ?? []));
}

function topicsOf(claimIds: readonly string[]) {
  return normalize(
    facts
      .filter(({ id }) => claimIds.includes(id))
      .flatMap(({ sourceId }) => sources[sourceId].topics)
      .join(' '),
  );
}

/**
 * One representative fact per source of a site subject (a page, or a section
 * of it): the focus a browser sends instead of folding the subject's label into
 * the question. A section link matches its own sources; a page link every
 * source of that page.
 */
export function focusFactIds(href: string) {
  const sourceIds = new Set<string>();
  const inPage = (sourceId: (typeof facts)[number]['sourceId']) =>
    sourceLink(sourceId, 'en').href.split('#')[0] === href.split('#')[0];
  const exact = facts.filter(
    ({ sourceId }) =>
      sourceLink(sourceId, 'en').href === href ||
      sourceLink(sourceId, 'de').href === href,
  );
  return (
    exact.length ? exact : facts.filter(({ sourceId }) => inPage(sourceId))
  )
    .filter(
      ({ sourceId }) => !sourceIds.has(sourceId) && sourceIds.add(sourceId),
    )
    .slice(0, MAX_TURN_CLAIMS)
    .map(({ id }) => id);
}

/**
 * The one decision shared by browser and gateway. The subject is what the
 * previous turn presented (its claim IDs, validated against the catalogue),
 * never a search through its answer text. A `focus` the browser decided (the
 * visitor chose a subject, or an earlier turn was recalled) replaces it and
 * needs no back-reference in the question.
 */
export function resolveTurn(
  history: readonly ChatTurn[],
  question: string,
  focusIds: readonly string[] = [],
): TurnResolution {
  const last = lastSubstantiveTurn(history);
  const claimIds = last?.claimIds ?? [];
  const picked = last && resolveListOrdinal(question, listedProjects(claimIds));
  if (picked) return { kind: 'pick', question: picked };
  const terms = normalize(question);
  if (subjectChange.test(terms)) return { kind: 'switch' };
  if (focusIds.length) {
    const topics = topicsOf(focusIds);
    return {
      kind: 'same',
      claimIds: focusIds,
      subject: topics,
      scope: topics,
    };
  }
  const year = YEAR_ONLY.exec(terms)?.[1];
  if (!last || !(year || refersBack(terms))) return { kind: 'none' };
  const previous = normalize(last.question);
  const topics = topicsOf(claimIds);
  return {
    kind: 'same',
    claimIds,
    subject: topics || previous,
    scope: topics ? previous + ' ' + topics : previous,
    ...(year ? { restated: askedForYear(last.question.trim(), year) } : {}),
  };
}
