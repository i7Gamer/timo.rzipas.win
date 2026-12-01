import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import { questionClauses } from './reviewed-questions';

const cv = /\b(?:cvs?|resumes?|lebenslauf|lebenslaeufe\w*|curriculum vitae)\b/;
/** Names the file itself: a download verb, or the file format. */
const fileWord =
  /\b(?:download\w*|herunter\w*|runter\w*|pdfs?|files?|datei\w*)\b/;

// Acquisition grammar: a verb that hands a file over ("send me", "gib mir"),
// or a first-person request to have it ("can I have", "kann ich … haben").
const acquireVerb =
  /\b(?:send|give|get|find|show|share|forward|hand|fetch|grab|email|mail|attach|gib|schick\w*|zeig\w*|finde\w*|bekomm\w*|erhalt\w*|teil\w*|oeffn\w*|open)\b/;
const wantsToHave =
  /\b(?:(?:can|could|may|might) i|(?:kann|koennte|darf|duerfte|kaeme) ich|i (?:d|would) like(?: to)?|i (?:want|need)(?: to)?|ich (?:moechte|brauche|haette gern\w*|will))\b/;
const haveVerb = /\b(?:have|haben|receive|bekommen|erhalten)\b/;
const acquires = (text: string) =>
  acquireVerb.test(text) || (wantsToHave.test(text) && haveVerb.test(text));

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
  /(?:^|[,\s])(?:but not|aber nicht|aber weder|weder|not|nicht|without|ohne|except)\s+[^,.?!;]*/;
/** A second request after "and" that the shared clause split does not know. */
const extraBreak = new RegExp(
  String.raw`\s+(?:and|und)\s+(?=(?:also |auch |noch )?(?:send|schick|download|lade|explain|erkl|list|nenn|summari|fass)\w*\b)`,
  'i',
);

/** "…, sag mir: spricht Timo Englisch?": the lead-in is not part of the question. */
const questionLeadIn =
  /^(?:(?:please|bitte) )?(?:sag(?:e)? mir|tell me|let me know)\s*[,:]?\s+(?=(?:who|what|which|where|how|when|why|did|does|do|is|are|can|wer|was|wie|wo|wann|warum|welch\w*|spricht|sprichst|hat|ist|kann)\b)/i;

/** One clause of a turn, in the order it was asked. */
export type CvClause =
  | {
      type: 'document';
      /** The languages named for the file; empty when none was named. */
      languages: Locale[];
      /** The languages the visitor ruled out ("but not the German one"). */
      excluded: Locale[];
    }
  | { type: 'fact'; text: string };

export type CvRequest = {
  /**
   * The files to offer, in page order: (named, or all) minus excluded. Empty
   * when the request excludes every file.
   */
  documents: Locale[];
  /** The ordered document and fact clauses of the turn. */
  clauses: CvClause[];
  /**
   * The fact clauses, each ended explicitly so none runs into the next;
   * unset when the turn asks for nothing but files.
   */
  fact?: string;
};

const mentioned = (text: string): Locale[] => {
  if (both.test(text)) return [...ALL_FILES];
  return ALL_FILES.filter((file) =>
    (file === 'en' ? english : german).test(text),
  );
};

const terminated = (text: string) => text.replace(/[.?!;\s]+$/, '') + '?';

/**
 * Per clause: a file request or something else (a fact question). The
 * document languages named and excluded ("only the English, not the German")
 * are the files', not the reply's. A request with no language offers the
 * page's file first, then the other; an excluded language never comes back.
 * Returns null when no clause asks for a file.
 */
export function cvRequest(
  question: string,
  pageLocale: Locale,
): CvRequest | null {
  const clauses: CvClause[] = [];
  let previousWasFile = false;
  const parts = questionClauses(question).flatMap((part) =>
    part.split(extraBreak),
  );
  for (const clause of parts) {
    const text = normalize(clause);
    const tail = negatedTail.exec(text);
    const kept = tail ? text.slice(0, tail.index) : text;
    const excluded = tail ? mentioned(tail[0]) : [];
    const languages = mentioned(kept);
    const handsOver = acquires(kept) || whereIs.test(kept);
    const asksFile: boolean = cv.test(kept)
      ? !factSignal.test(kept) &&
        (handsOver ||
          startsWithDownload.test(kept) ||
          (existsAsFile.test(kept) && fileWord.test(kept)) ||
          (languages.length > 0 && fileWord.test(kept)))
      : previousWasFile &&
        languages.length > 0 &&
        handsOver &&
        !factSignal.test(kept);
    previousWasFile = asksFile;
    if (asksFile) clauses.push({ type: 'document', languages, excluded });
    else if (clause.trim())
      clauses.push({
        type: 'fact',
        text: clause.trim().replace(questionLeadIn, ''),
      });
  }
  const requests = clauses.filter(
    (clause): clause is Extract<CvClause, { type: 'document' }> =>
      clause.type === 'document',
  );
  if (!requests.length) return null;
  const named = new Set(requests.flatMap(({ languages }) => languages));
  const ruledOut = new Set(requests.flatMap(({ excluded }) => excluded));
  const wanted = named.size
    ? ALL_FILES.filter((file) => named.has(file))
    : [pageLocale, ...ALL_FILES.filter((file) => file !== pageLocale)];
  const documents = wanted.filter((file) => !ruledOut.has(file));
  const factTexts = clauses.flatMap((clause) =>
    clause.type === 'fact' ? [clause.text] : [],
  );
  const fact = factTexts
    .map((text, index) =>
      index < factTexts.length - 1 ? terminated(text) : text,
    )
    .join(' ');
  return { documents, clauses, ...(fact ? { fact } : {}) };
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
