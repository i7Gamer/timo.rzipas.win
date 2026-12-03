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
const english = /\b(?:english|englisch\w*)\b/;
const german = /\b(?:german|deutsch\w*)\b/;
const both = /\b(?:both|beide\w*)\b/;
/** "in both languages": the edition, not a question about Timo's languages. */
const editionOfAll =
  /\b(?:in|auf)\s+(?:both|all|beiden?|allen?)\s+(?:languages|sprachen)\b/;
/** Languages the CV does not exist in: no file, and the reply says so. */
const OTHER_LANGUAGES = [
  // Dialects that contain "german"/"deutsch" come first.
  'swiss german|schweizer deutsch\\w*|schweizerdeutsch\\w*',
  'basque|baskisch\\w*',
  'catalan|katalanisch\\w*',
  'french|franzoesisch\\w*',
  'spanish|spanisch\\w*',
  'italian|italienisch\\w*',
  'portuguese|portugiesisch\\w*',
  'dutch|niederlaendisch\\w*',
  'polish|polnisch\\w*',
  'russian|russisch\\w*',
  'chinese|chinesisch\\w*',
  'japanese|japanisch\\w*',
  'turkish|tuerkisch\\w*',
  'arabic|arabisch\\w*',
  'romansh|rumantsch|romanisch\\w*|raetoromanisch\\w*',
  'korean|koreanisch\\w*',
  'swedish|schwedisch\\w*',
  'norwegian|norwegisch\\w*',
  'danish|daenisch\\w*',
  'finnish|finnisch\\w*',
  'greek|griechisch\\w*',
  'czech|tschechisch\\w*',
  'hungarian|ungarisch\\w*',
  'romanian|rumaenisch\\w*',
  'ukrainian|ukrainisch\\w*',
  'bulgarian|bulgarisch\\w*',
  'croatian|kroatisch\\w*',
  'serbian|serbisch\\w*',
  'hebrew|hebraeisch\\w*',
  'hindi|thai|latin|latein\\w*|vietnamese|vietnamesisch\\w*|persian|persisch\\w*|swahili',
].join('|');
const otherLanguage = new RegExp(String.raw`\b(?:${OTHER_LANGUAGES})\b`);
const otherLanguageEverywhere = new RegExp(otherLanguage.source, 'g');
/** The text without the missing languages named in it ("Swiss German"). */
const withoutOtherLanguages = (text: string) =>
  text.replace(otherLanguageEverywhere, ' ');
/** "I would like the German CV": a wish whose object is the CV itself. */
const wantsCv = new RegExp(
  wantsToHave.source +
    String.raw`\s+(?:(?:an?|the|your|his|timo s|ein\w*|gern\w*|den|die|das|dein\w*|sein\w*|german|english|deutsch\w*|englisch\w*|${OTHER_LANGUAGES})\s+){0,3}` +
    cv.source,
);
const acquires = (text: string) =>
  acquireVerb.test(text) ||
  wantsCv.test(text) ||
  (wantsToHave.test(text) && (haveVerb.test(text) || fileWord.test(text)));
/** "Don't send me the CV", "Bitte keinen Lebenslauf schicken": the file is refused. */
const refusedLead =
  /^(?:(?:please|bitte) )?(?:do not|don t|dont|never)\b|\bkein\w*\b/;
/** "I don't want the CV in German": an edition turned down, not asked for. */
const rejectsEdition =
  /\b(?:do not|don t|dont) (?:want|need|like)\b|\bich (?:moechte|brauche|will|haette gern\w*)\b.*\bnicht\b/;
/** Sentences are separate requests: "Not the German CV. Send me the English one." */
const sentenceBreak = /(?<=[.!?])\s+(?=\p{L})/u;
const trailingNegation = /\b(?:nicht|nie)$/;
/** "…which languages are in it": a pronoun that stands for the file just named. */
const inItEn = /\b(?:in|on|from) (?:it|that|them)\b/i;
const itEn = /\bit\b/i;
const inItDe = /\b(?:darin|drin|daraus)\b/i;

const ALL_FILES: readonly Locale[] = ['en', 'de'];
/** "Where is the German CV?": asks for the file's place, not its content. */
const whereIs = /\b(?:where is|where are|wo ist|wo sind)\b/;
/** "Do you have an English CV?": asks whether the file exists; the file answers it. */
const asksAvailability =
  /\b(?:do you have|have you got|hast du|haben sie|habt ihr|gibt es|is there|are there)\b/;
/** "…, but please send me the English one": a second request after a rejection. */
const butBreak =
  /,?\s+(?:but|aber)\s+(?=(?:please |bitte )?(?:send|schick|gib|give|download|lade|share|show|zeig)\w*\b)/i;
const existsAsFile = /\b(?:is there|are there|gibt es)\b/;
const startsWithDownload = /^(?:(?:please|bitte) )?(?:download|lade)\b/;
/** The content of a CV: what it says, lists or how good a skill on it is. */
const factSignal =
  /\b(?:what|which|who|why|when|does|did|tell|summari[sz]e|was|wer|welche\w*|warum|wann|erzaehl\w*|fass\w*|\w*(?:level|niveau|languages|sprachen|sprachkenntnisse|kenntnisse|skills|erfahrung|experience|education|ausbildung|listed|aufgefuehrt|says|steht|stehen))\b/;
/** "the projects on your CV": the CV is where the content is, not the object. */
const contentOfCv =
  /\b(?:projects?|projekte\w*|certificates?|zertifikate?|internships?|praktika|degrees?|abschluesse?)\s+(?:on|in|from|of|auf|aus|im)\s+(?:(?:your|his|timo s|the|deinem|seinem|timos|dem)\s+)?(?:cv|resume|lebenslauf)\b/;
const asksContent = (text: string) =>
  factSignal.test(text) || contentOfCv.test(text);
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
      /** A language the CV does not exist in was named ("in French"). */
      unsupported: boolean;
    }
  | { type: 'fact'; text: string };

export type CvRequest = {
  /**
   * The files to offer, in page order: (named, or all) minus excluded. Empty
   * when the request excludes every file.
   */
  documents: Locale[];
  /** The visitor refused the file ("Don't send me the CV"): offer none. */
  declined?: true;
  /** Only languages the CV does not exist in were named: no file exists. */
  unavailable?: true;
  /** The ordered document and fact clauses of the turn. */
  clauses: CvClause[];
  /**
   * The fact clauses, each ended explicitly so none runs into the next;
   * unset when the turn asks for nothing but files.
   */
  fact?: string;
};

const mentioned = (text: string): Locale[] => {
  if (both.test(text) || editionOfAll.test(text)) return [...ALL_FILES];
  return ALL_FILES.filter((file) =>
    (file === 'en' ? english : german).test(text),
  );
};

const terminated = (text: string) => text.replace(/[.?!;\s]+$/, '') + '?';

/** The clause with a pronoun for the file just named replaced by the CV. */
const resolveFileReference = (clause: string) => {
  if (inItDe.test(clause)) return clause.replace(inItDe, 'im Lebenslauf');
  if (inItEn.test(clause)) return clause.replace(inItEn, 'in the CV');
  return clause.replace(itEn, 'the CV');
};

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
  let declined = false;
  const refusedFiles = new Set<Locale>();
  const parts = questionClauses(question).flatMap((part) =>
    part
      .split(sentenceBreak)
      .flatMap((sentence) => sentence.split(butBreak))
      .flatMap((piece) => piece.split(extraBreak)),
  );
  for (const clause of parts) {
    const text = normalize(clause);
    const tail = negatedTail.exec(text);
    const kept = tail ? text.slice(0, tail.index) : text;
    const excluded = tail ? mentioned(withoutOtherLanguages(tail[0])) : [];
    const languages = mentioned(withoutOtherLanguages(kept));
    const handsOver = acquires(kept) || whereIs.test(kept);
    // "in both languages" names the edition; it is not a question.
    const content = kept.replace(editionOfAll, ' ');
    if (cv.test(text) && rejectsEdition.test(text)) {
      const turnedDown = mentioned(withoutOtherLanguages(text));
      if (turnedDown.length)
        turnedDown.forEach((file) => refusedFiles.add(file));
      else declined = true;
      // "I don't want the German CV, but send me the English": the next
      // clause names the edition that is wanted.
      previousWasFile = turnedDown.length > 0;
      continue;
    }
    const refuses =
      cv.test(text) &&
      acquires(text) &&
      (refusedLead.test(text) || trailingNegation.test(text));
    if (refuses) {
      declined = true;
      previousWasFile = false;
      // "Do not send me the CV, which languages do you speak?": the rest asks.
      const rest = clause
        .split(/\s*,\s+/)
        .slice(1)
        .join(', ')
        .trim();
      if (rest) clauses.push({ type: 'fact', text: rest });
      continue;
    }
    const asksFile: boolean = cv.test(kept)
      ? !asksContent(content) &&
        (handsOver ||
          // Only a named edition makes it a file request: "Do you have a CV?" is a fact.
          (asksAvailability.test(kept) &&
            (languages.length > 0 || otherLanguage.test(kept))) ||
          startsWithDownload.test(kept) ||
          (existsAsFile.test(kept) && fileWord.test(kept)) ||
          (languages.length > 0 && fileWord.test(kept)))
      : previousWasFile &&
        languages.length > 0 &&
        handsOver &&
        !asksContent(content);
    const followsFile = previousWasFile;
    previousWasFile = asksFile;
    if (asksFile)
      clauses.push({
        type: 'document',
        languages,
        excluded,
        unsupported: otherLanguage.test(kept),
      });
    else if (clause.trim()) {
      const text = clause.trim().replace(questionLeadIn, '');
      clauses.push({
        type: 'fact',
        text: followsFile ? resolveFileReference(text) : text,
      });
    }
  }
  const requests = clauses.filter(
    (clause): clause is Extract<CvClause, { type: 'document' }> =>
      clause.type === 'document',
  );
  if (!requests.length) {
    const asked = clauses.flatMap((clause) =>
      clause.type === 'fact' ? [clause.text] : [],
    );
    return declined && asked.length
      ? { documents: [], declined: true, clauses, fact: asked.join(' ') }
      : null;
  }
  const named = new Set(requests.flatMap(({ languages }) => languages));
  const ruledOut = new Set([
    ...requests.flatMap(({ excluded }) => excluded),
    ...refusedFiles,
  ]);
  const wanted = named.size
    ? ALL_FILES.filter((file) => named.has(file))
    : [pageLocale, ...ALL_FILES.filter((file) => file !== pageLocale)];
  const unavailable =
    !named.size && requests.some(({ unsupported }) => unsupported);
  const documents = unavailable
    ? []
    : wanted.filter((file) => !ruledOut.has(file));
  const factTexts = clauses.flatMap((clause) =>
    clause.type === 'fact' ? [clause.text] : [],
  );
  const fact = factTexts
    .map((text, index) =>
      index < factTexts.length - 1 ? terminated(text) : text,
    )
    .join(' ');
  return {
    documents,
    ...(unavailable ? { unavailable: true as const } : {}),
    clauses,
    ...(fact ? { fact } : {}),
  };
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
/** "And in Swedish?": a language the CV does not exist in, asked as a follow-up. */
const switchUnavailable = new RegExp(
  String.raw`^(?:(?:and|und|what about|how about|und was ist mit|wie waere es mit) )?(?:(?:in|auf) )?(?:the |die |den |das )?(?:${OTHER_LANGUAGES})(?: (?:one|version|please|bitte|cv|lebenslauf|pdf))*$`,
);

/**
 * Whether a short follow-up after a document turn asks for an edition that
 * does not exist ("And in Swedish?"): it stays on the CV and says so.
 */
export function cvUnavailableSwitch(
  question: string,
  previous?: readonly Locale[],
  /** The previous turn was about the CV even though it offered no file. */
  afterCvTurn = false,
): boolean {
  return (
    (afterCvTurn || Boolean(previous?.length)) &&
    switchUnavailable.test(
      normalize(question)
        .replace(/[?!.]+$/, '')
        .trim(),
    )
  );
}

/**
 * The CV files a short follow-up asks for after a document turn ("And in
 * English?", "die andere", "beide"), or null when it is not one. It only
 * applies when the previous presented turn offered documents.
 */
export function cvLanguageSwitch(
  question: string,
  previous?: readonly Locale[],
  /** The previous turn was about the CV even though it offered no file. */
  afterCvTurn = false,
): Locale[] | null {
  if (!previous?.length && !afterCvTurn) return null;
  const text = normalize(question);
  if (switchEnglish.test(text)) return ['en'];
  if (switchGerman.test(text)) return ['de'];
  if (switchBoth.test(text)) return [...ALL_DOCUMENTS];
  if (switchOther.test(text)) {
    const rest = ALL_DOCUMENTS.filter((file) => !previous?.includes(file));
    return rest.length ? rest : null;
  }
  return null;
}
