import type { Locale } from '../../i18n';
import { normalize } from './catalog';

const cv = /\b(?:cvs?|resumes?|lebenslauf|lebenslaeufe\w*|curriculum vitae)\b/;
/** Asks for the file itself, not for what it says. */
const retrieval =
  /\b(?:download\w*|herunterlad\w*|runterlad\w*|pdfs?|files?|datei\w*|send|give|get|gib|schick\w*|show|zeig\w*)\b/;
/** Questions and summaries about the CV stay on the evidence route. */
const aboutContent =
  /\b(?:what|which|who|how|why|when|where|does|did|is|are|tell|summari[sz]e|was|wie|wer|welche\w*|warum|wann|wo|erzaehl\w*|fass\w*)\b/;
const english = /\b(?:english|englisch\w*)\b/;
const german = /\b(?:german|deutsch\w*)\b/;
const both = /\b(?:both|beide\w*)\b/;

/**
 * The CV files an explicit retrieval request names by language, in page
 * order ("Download the German CV"), or null when the question is not one and
 * the ordinary route answers. The language is the file's, not the reply's.
 */
export function cvDownloadRequest(question: string): Locale[] | null {
  const text = normalize(question);
  if (!cv.test(text) || !retrieval.test(text) || aboutContent.test(text))
    return null;
  const all = both.test(text);
  const files: Locale[] = [];
  if (all || english.test(text)) files.push('en');
  if (all || german.test(text)) files.push('de');
  return files.length ? files : null;
}
