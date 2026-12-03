import type { Locale } from '../../i18n';
import { questionLocale } from './conversation.ts';
import {
  cvLanguageSwitch,
  cvRequest,
  cvUnavailableSwitch,
} from './cv-download.ts';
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
  action: 'document' | 'fact';
  /** The language the reply is written in. */
  replyLocale: Locale;
  /** The document languages requested, in page order; set for a document. */
  documents?: Locale[];
  /** Only languages the CV does not exist in were named: no file exists. */
  unavailable?: true;
  /** A mixed turn: the clauses that are not a file, answered as a fact. */
  factQuestion?: string;
  /** Canonical IDs of the subjects the question names. */
  subjects: string[];
};

export function planQuestion(
  question: string,
  fallback: Locale,
  /** The documents the previous presented turn offered, if any. */
  previousDocuments?: readonly Locale[],
  /** The previous turn was a CV turn that offered no file (an unavailable edition). */
  afterCvTurn = false,
): QuestionPlan {
  const request = cvRequest(question, fallback);
  // A refused file ("Don't send me the CV") offers none, even after a file turn.
  const switchUnavailable =
    !request && cvUnavailableSwitch(question, previousDocuments, afterCvTurn);
  const documents = request
    ? request.declined
      ? undefined
      : request.documents
    : switchUnavailable
      ? []
      : cvLanguageSwitch(question, previousDocuments, afterCvTurn);
  const mixed = request?.fact;
  return {
    action: documents && !mixed ? 'document' : 'fact',
    replyLocale: questionLocale(question, fallback),
    ...(documents ? { documents } : {}),
    ...(request?.unavailable || switchUnavailable
      ? { unavailable: true as const }
      : {}),
    ...(mixed ? { factQuestion: mixed } : {}),
    subjects: canonicalSubjects(normalize(question)),
  };
}
