import type { Locale } from '../../i18n';
import { normalize } from './catalog';

const cv = /\b(?:cvs?|resumes?|lebenslauf|lebenslaeufe\w*|curriculum vitae)\b/;
/** Names the file itself: a download verb, or the file format. */
const fileWord =
  /\b(?:download\w*|herunter\w*|runter\w*|pdfs?|files?|datei\w*)\b/;
/** Verbs that hand the file over ("send me", "gib mir", "where can I find"). */
const handOver =
  /\b(?:send|give|get|find|gib|schick\w*|show|zeig\w*|finde\w*|bekomm\w*|erhalt\w*)\b/;
/** Questions and summaries about the CV's content stay on the evidence route. */
const aboutContent =
  /\b(?:what|which|who|why|when|does|did|is|are|tell|summari[sz]e|was|wer|welche\w*|warum|wann|erzaehl\w*|fass\w*)\b/;
const english = /\b(?:english|englisch\w*)\b/;
const german = /\b(?:german|deutsch\w*)\b/;
const both = /\b(?:both|beide\w*)\b/;

/**
 * The CV files an explicit retrieval request names by language, in page
 * order ("Download the German CV", "Wo lade ich den englischen Lebenslauf
 * herunter?"), or null when the question is not one and the ordinary route
 * answers. "Where/how … download" asks to acquire the file; what the CV says
 * or whether Timo speaks a language stays on the content route. The language
 * is the file's, not the reply's.
 */
export function cvDownloadRequest(question: string): Locale[] | null {
  const text = normalize(question);
  if (!cv.test(text) || aboutContent.test(text)) return null;
  // "Where/how … CV" without a file word or a verb that hands the file over
  // is a question about the CV, not a request for it.
  if (!fileWord.test(text) && !handOver.test(text)) return null;
  const all = both.test(text);
  const files: Locale[] = [];
  if (all || english.test(text)) files.push('en');
  if (all || german.test(text)) files.push('de');
  return files.length ? files : null;
}

const switchLead = '^(?:(?:and|und) )?(?:(?:in|auf|the|die|den|das|der) )?';
const switchTail = '(?: (?:one|version|please|bitte|cv|lebenslauf|pdf))*$';
const switchTo = (word: string) => new RegExp(switchLead + word + switchTail);
const switchEnglish = switchTo('(?:english|englisch[a-z]*)');
const switchGerman = switchTo('(?:german|deutsch[a-z]*)');
const switchBoth = switchTo('(?:both|beide[sn]?)');
const switchOther = switchTo('(?:other|andere[nr]?)');
const ALL_DOCUMENTS: Locale[] = ['en', 'de'];

/**
 * The CV files a short follow-up asks for after a document turn ("And in
 * English?", "die andere", "beide"), or null when it is not one. It only
 * applies when the previous presented turn offered documents.
 */
export function cvLanguageSwitch(
  question: string,
  previous?: readonly Locale[],
): Locale[] | null {
  if (!previous?.length) return null;
  const text = normalize(question);
  if (switchEnglish.test(text)) return ['en'];
  if (switchGerman.test(text)) return ['de'];
  if (switchBoth.test(text)) return [...ALL_DOCUMENTS];
  if (switchOther.test(text)) {
    const rest = ALL_DOCUMENTS.filter((file) => !previous.includes(file));
    return rest.length ? rest : null;
  }
  return null;
}
