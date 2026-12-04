import type { Locale } from '../../i18n';
import { questionLocale, replyLanguageSwitch } from './conversation.ts';
import { cvRequest, editionFollowUp } from './cv-download.ts';
import { canonicalSubjects } from './subjects.ts';
import { normalize } from './catalog.ts';

export { canonicalSubjects } from './subjects.ts';

/**
 * What a question asks for, independent of how it is answered: a document
 * (the CV files, whose language is the file's) or a fact. The reply language
 * and the subject IDs are the same for both, so a later presented-turn record
 * can reuse this intent as it is.
 */
export type QuestionPlan = {
  action: 'document' | 'fact' | 'language';
  /** The language the reply is written in. */
  replyLocale: Locale;
  /** Both CV files, the named edition first; set by any turn naming the CV. */
  documents?: Locale[];
  /** An edition the CV does not exist in was named: one line says so. */
  unavailable?: true;
  /** The turn asks which languages the file is in: one line answers it. */
  languages?: true;
  /** A mixed turn: the clauses that are not a file, answered as a fact. */
  factQuestion?: string;
  /** Canonical IDs of the subjects the question names. */
  subjects: string[];
};

/**
 * @param offeredFiles the turn right before offered the CV files, so a short
 *   edition follow-up ("The German one") is a request for them.
 */
export function planQuestion(
  question: string,
  fallback: Locale,
  offeredFiles = false,
): QuestionPlan {
  const request =
    cvRequest(question, fallback) ??
    (offeredFiles ? editionFollowUp(question, fallback) : null);
  const switched = request ? null : replyLanguageSwitch(question);
  if (switched)
    return {
      action: 'language',
      replyLocale: switched,
      subjects: [],
    };
  return {
    action: request && !request.fact ? 'document' : 'fact',
    replyLocale: questionLocale(question, fallback),
    ...(request ? { documents: request.documents } : {}),
    ...(request?.unavailable ? { unavailable: true as const } : {}),
    ...(request?.languages ? { languages: true as const } : {}),
    ...(request?.fact ? { factQuestion: request.fact } : {}),
    subjects: canonicalSubjects(normalize(question)),
  };
}
