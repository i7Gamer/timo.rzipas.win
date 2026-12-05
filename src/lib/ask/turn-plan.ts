import { exampleMatch, normalize } from './catalog';
import { pickSubject, resolveChoice } from './conversation';
import { findEarlierTurn, recallChat, type ChatTurn } from './history';
import { PROJECTS_PATH } from './project-context';
import { asksDateCheck, asksDetail } from './recorded-details';
import { namesNoEvent } from './requested-attribute';
import type { AnswerChoice } from './reviewed-questions';
import type { SiteSubject } from './site-content';
import { resolveTurn } from './turn-subject';

/** "Go back to Tutto", "Back to Tutto: what is it?": groups are subject and rest. */
export const earlierTopic =
  /^(?:(?:go |going )?back to|zur(?:ue|ü)ck (?:zu|zum|zur))\s+([^,:;]+)(?:\s*[,;:]\s*(.+))?$/i;

export type PlannedTurn<T extends ChatTurn & { subjects: SiteSubject[] }> =
  | { kind: 'choices'; ids: readonly string[] }
  | { kind: 'recall'; recalled: NonNullable<ReturnType<typeof recallChat<T>>> }
  | { kind: 'earlier'; turn: T }
  | { kind: 'example'; example: NonNullable<ReturnType<typeof exampleMatch>> }
  | {
      kind: 'ask';
      /** The question once a list pick or a bare year is resolved. */
      rawQuestion: string;
      /** What goes on to the site and gateway. */
      question: string;
      /** The subject the visitor chose among the pending ones. */
      chosen: SiteSubject | undefined;
      /** A chosen subject (not the projects list) answers the pending question. */
      unresolved: string | undefined;
      choseSpelling: boolean;
      /** A detail question that names no event. */
      vagueDetail: boolean;
      /** The “back to X” cue, if any. */
      pivot: RegExpExecArray | null;
      /** The earlier turn that cue names, when there is one. */
      earlier: T | undefined;
      /** The visitor chose the projects list among the pending subjects. */
      projectListChosen: boolean;
    };

export interface TurnInput<T extends ChatTurn & { subjects: SiteSubject[] }> {
  transcript: readonly T[];
  /** The whole line the visitor typed. */
  line: string;
  /** The line without a greeting prefix or clause plan wrapper. */
  spokenQuestion: string;
  offeredChoices?: readonly AnswerChoice[];
  clickedChoice?: AnswerChoice;
  pending?: { question: string; subjects: SiteSubject[]; spelling?: true };
}

/**
 * The decisions of a submitted question that need no page: which offered
 * choice, recalled turn, earlier topic or example it names, and else the
 * question to send on. Pure, so the browser and the tests share it.
 */
export function planTurn<T extends ChatTurn & { subjects: SiteSubject[] }>({
  transcript,
  line,
  spokenQuestion,
  offeredChoices,
  clickedChoice,
  pending,
}: TurnInput<T>): PlannedTurn<T> {
  const resolvedTurn = resolveTurn(transcript, spokenQuestion);
  const rawQuestion =
    resolvedTurn.kind === 'pick'
      ? resolvedTurn.question
      : (resolvedTurn.kind === 'same' && resolvedTurn.restated) ||
        spokenQuestion;
  const clicked = offeredChoices?.find(
    ({ id, label }) => id === clickedChoice?.id && label === line,
  );
  const ids =
    clicked?.ids ??
    (offeredChoices && resolveChoice(rawQuestion, offeredChoices));
  if (ids) return { kind: 'choices', ids };
  const recalled = recallChat(rawQuestion, [...transcript]);
  if (recalled) return { kind: 'recall', recalled };
  const pivot = earlierTopic.exec(rawQuestion);
  const earlier =
    pivot &&
    findEarlierTurn(
      transcript.filter(({ subjects }) => subjects.length),
      pivot[1],
    );
  if (earlier && !pivot[2]) return { kind: 'earlier', turn: earlier };
  const chosen = pending && pickSubject(rawQuestion, pending.subjects);
  const unresolved =
    chosen && chosen.href !== PROJECTS_PATH ? pending?.question : undefined;
  const vagueDetail =
    (asksDetail(normalize(line)) || asksDateCheck(normalize(line))) &&
    namesNoEvent(normalize(line));
  const question =
    unresolved ??
    (pivot?.[2]
      ? earlier
        ? pivot[2]
        : pivot[2] + ' (' + pivot[1] + ')'
      : (pivot?.[1] ?? rawQuestion));
  const example = exampleMatch(question);
  if (example) return { kind: 'example', example };
  return {
    kind: 'ask',
    rawQuestion,
    question,
    chosen: chosen || undefined,
    unresolved,
    choseSpelling: Boolean(chosen && pending?.spelling),
    vagueDetail: Boolean(vagueDetail),
    pivot,
    earlier: earlier || undefined,
    projectListChosen: chosen?.href === PROJECTS_PATH,
  };
}
