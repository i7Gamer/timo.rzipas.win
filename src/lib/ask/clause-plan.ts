import type { Locale } from '../../i18n';
import { questionLocale } from './conversation.ts';
import { cvLanguageSwitch, cvRequest } from './cv-download.ts';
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
): QuestionPlan {
  const request = cvRequest(question, fallback);
  const documents =
    request?.documents ?? cvLanguageSwitch(question, previousDocuments);
  const mixed = request?.fact;
  return {
    action: documents && !mixed ? 'document' : 'fact',
    replyLocale: questionLocale(question, fallback),
    ...(documents ? { documents } : {}),
    ...(mixed ? { factQuestion: mixed } : {}),
    subjects: canonicalSubjects(normalize(question)),
  };
}
