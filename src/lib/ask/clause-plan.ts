import type { Locale } from '../../i18n';
import { questionLocale } from './conversation.ts';
import { cvDownloadRequest, cvLanguageSwitch } from './cv-download.ts';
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
  /** Canonical IDs of the subjects the question names. */
  subjects: string[];
};

export function planQuestion(
  question: string,
  fallback: Locale,
  /** The documents the previous presented turn offered, if any. */
  previousDocuments?: readonly Locale[],
): QuestionPlan {
  const documents =
    cvDownloadRequest(question) ??
    cvLanguageSwitch(question, previousDocuments);
  return {
    action: documents ? 'document' : 'fact',
    replyLocale: questionLocale(question, fallback),
    ...(documents ? { documents } : {}),
    subjects: canonicalSubjects(normalize(question)),
  };
}
