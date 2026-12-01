import type { Locale } from '../../i18n';
import { normalize } from './catalog';

const cv = /\b(?:cvs?|resumes?|lebenslauf|lebenslaeufe\w*|curriculum vitae)\b/;
/** Names the file itself: a download verb, or the file format. */
const fileWord =
  /\b(?:download\w*|herunter\w*|runter\w*|pdfs?|files?|datei\w*)\b/;
/** Verbs that hand the file over ("send me", "gib mir", "where can I find"). */
const handOver =
  /\b(?:send|give|get|find|gib|schick\w*|show|zeig\w*|finde\w*|bekomm\w*|erhalt\w*)\b/;
const english = /\b(?:english|englisch\w*)\b/;
const german = /\b(?:german|deutsch\w*)\b/;
const both = /\b(?:both|beide\w*)\b/;

const ALL_FILES: readonly Locale[] = ['en', 'de'];
/** "Where is the German CV?": asks for the file's place, not its content. */
const whereIs = /\b(?:where is|where are|wo ist|wo sind)\b/;
const existsAsFile = /\b(?:is there|are there|gibt es)\b/;
const startsWithDownload = /^(?:(?:please|bitte) )?(?:download|lade)\b/;
/** The content of a CV: what it says, lists or how good a skill on it is. */
const factSignal =
  /\b(?:what|which|who|why|when|does|did|tell|summari[sz]e|was|wer|welche\w*|warum|wann|erzaehl\w*|fass\w*|\w*(?:level|niveau|languages|sprachen|sprachkenntnisse|kenntnisse|skills|erfahrung|experience|education|ausbildung|listed|aufgefuehrt|says|steht|stehen))\b/;
/** "…, not the German one": the language the file must not be. */
const negatedTail =
  /(?:^|[,\s])(?:but not|aber nicht|not|nicht|without|ohne|except)\s+[^,.?!;]*/;
/** A second request after "and": it starts with a verb or a question word. */
const clauseStarters =
  '(?:also |auch |noch )?(?:tell|show|zeig|erz[aä]hl|gib|give|send|schick|what|was|wer|wie|how|explain|erkl|list|nenn|summari|fass|download|lade|which|welch|where|wo)';
const clauseBreak = new RegExp(
  String.raw`(?<=[.?!;])\s+|\s+(?:and|und)\s+(?=${clauseStarters}\w*\b)`,
  'i',
);

export type CvRequest = {
  /** The files asked for, in page order; a file-only ask has nothing else. */
  documents: Locale[];
  /** The clauses that ask for something other than a file, as written. */
  fact?: string;
};

const mentioned = (text: string): Locale[] => {
  if (both.test(text)) return [...ALL_FILES];
  return ALL_FILES.filter((file) =>
    (file === 'en' ? english : german).test(text),
  );
};

/**
 * Per clause: a file, a fact on the CV, or something else. The document
 * languages named (and excluded: "only the English, not the German") are the
 * files', not the reply's. An unqualified hand-over request offers the page's
 * file first, then the other. Returns null when no clause asks for a file.
 */
export function cvRequest(
  question: string,
  pageLocale: Locale,
): CvRequest | null {
  const named = new Set<Locale>();
  const facts: string[] = [];
  let offered = false;
  let previousWasFile = false;
  for (const clause of question.split(clauseBreak)) {
    const text = normalize(clause);
    const tail = negatedTail.exec(text);
    const kept = tail ? text.slice(0, tail.index) : text;
    const excluded = tail ? mentioned(tail[0]) : [];
    const asked = mentioned(kept).filter((file) => !excluded.includes(file));
    const handsOver = handOver.test(kept) || whereIs.test(kept);
    const asksFile: boolean = cv.test(kept)
      ? !factSignal.test(kept) &&
        (handsOver ||
          startsWithDownload.test(kept) ||
          (existsAsFile.test(kept) && fileWord.test(kept)) ||
          (asked.length > 0 && fileWord.test(kept)))
      : previousWasFile &&
        asked.length > 0 &&
        handsOver &&
        !factSignal.test(kept);
    previousWasFile = asksFile;
    if (!asksFile) {
      if (clause.trim()) facts.push(clause.trim());
      continue;
    }
    if (asked.length) for (const code of asked) named.add(code);
    else offered = true;
  }
  if (!named.size && !offered) return null;
  const documents = named.size
    ? ALL_FILES.filter((file) => named.has(file))
    : [pageLocale, ...ALL_FILES.filter((file) => file !== pageLocale)];
  return { documents, ...(facts.length ? { fact: facts.join(' ') } : {}) };
}

/**
 * The CV files an explicit retrieval request names, in page order ("Download
 * the German CV", "Wo lade ich den englischen Lebenslauf herunter?"), or null
 * when the question is not a file-only request and the ordinary route (or a
 * mixed plan) takes it. What the CV says stays on the content route.
 */
export function cvDownloadRequest(
  question: string,
  pageLocale: Locale = 'en',
): Locale[] | null {
  const request = cvRequest(question, pageLocale);
  return request && !request.fact ? request.documents : null;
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
