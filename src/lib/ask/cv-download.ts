import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import { replyLanguageSwitch } from './conversation';
import { questionClauses } from './reviewed-questions';

const cv =
  /\b(?:cvs?|resumes?|lebenslauf(?:e?s)?|lebenslaeufe\w*|curriculum vitae)\b/;
const english = /\b(?:english|englisch\w*)\b/;
const german = /\b(?:german|deutsch\w*)\b/;
/** "in both languages": the offer's own wording, not a question about languages. */
const editionOfAll =
  /\b(?:in|auf)\s+(?:both|all|beiden?|allen?)\s+(?:languages|sprachen)\b/;
/**
 * Aliases and dialects the locale data below does not name (Swiss German,
 * Mandarin, Farsi, adjective stems). Together with that table: the languages
 * the CV does not exist in, named in a request for the file: both files are still
 * offered and one line says only English and German exist. A question about
 * the CV's content (\"does it say he speaks French\") is not such a request. Dialects that
 * contain "german"/"deutsch" come first so they never name an edition.
 */
const UNAVAILABLE_LANGUAGES = [
  'swiss german|schweizer deutsch\\w*|schweizerdeutsch\\w*',
  'french|franzoesisch\\w*',
  'spanish|spanisch\\w*',
  'italian|italienisch\\w*',
  'portuguese|portugiesisch\\w*',
  'dutch|niederlaendisch\\w*',
  'swedish|schwedisch\\w*',
  'polish|polnisch\\w*',
  'russian|russisch\\w*',
  'chinese|mandarin|cantonese|chinesisch\\w*|mandarin\\w*|kantonesisch\\w*',
  'japanese|japanisch\\w*',
  'turkish|tuerkisch\\w*',
  'arabic|arabisch\\w*',
  'korean|koreanisch\\w*',
  'romansh|raetoromanisch\\w*|romanisch\\w*',
  'basque|baskisch\\w*',
  'danish|daenisch\\w*',
  'norwegian|norwegisch\\w*',
  'finnish|finnisch\\w*',
  'icelandic|islaendisch\\w*',
  'czech|tschechisch\\w*',
  'slovak|slowakisch\\w*',
  'slovenian|slovene|slowenisch\\w*',
  'hungarian|ungarisch\\w*',
  'romanian|rumaenisch\\w*',
  'bulgarian|bulgarisch\\w*',
  'croatian|kroatisch\\w*',
  'serbian|serbisch\\w*',
  'bosnian|bosnisch\\w*',
  'albanian|albanisch\\w*',
  'macedonian|mazedonisch\\w*',
  'greek|griechisch\\w*',
  'ukrainian|ukrainisch\\w*',
  'estonian|estnisch\\w*',
  'latvian|lettisch\\w*',
  'lithuanian|litauisch\\w*',
  'catalan|katalanisch\\w*',
  'irish|irisch\\w*',
  'welsh|walisisch\\w*',
  'hebrew|hebraeisch\\w*',
  'persian|farsi|persisch\\w*',
  'hindi|urdu|bengali|bengalisch\\w*|tamil|swahili',
  'thai|thailaendisch\\w*',
  'vietnamese|vietnamesisch\\w*',
  'indonesian|indonesisch\\w*',
  'latin|lateinisch\\w*',
].join('|');
/**
 * Every ISO 639-1 language name, in English and German, from the browser's own
 * locale data. English names double as the adjective ("the Nepali CV"); a
 * German name takes adjective endings ("den nepalesischen Lebenslauf"), which
 * the trailing \w* covers. English and German themselves are the two editions.
 */
const LANGUAGE_NAME_LOCALES = ['en', 'de'] as const;
const LETTER_CODES = Array.from({ length: 26 }, (_, index) =>
  String.fromCharCode(97 + index),
);
const isEditionName = (name: string) => english.test(name) || german.test(name);
const regexEscape = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
const iso6391Names = LANGUAGE_NAME_LOCALES.flatMap((locale) => {
  const display = new Intl.DisplayNames(locale, {
    type: 'language',
    fallback: 'none',
  });
  return LETTER_CODES.flatMap((first) =>
    LETTER_CODES.map((second) => display.of(first + second)),
  );
})
  // "Norwegian (Bokmål)": the qualifier is not part of what a visitor types.
  .map((name) =>
    normalize(name ?? '')
      .replace(/\s*\(.*$/, '')
      .trim(),
  )
  .filter((name) => name && !isEditionName(name));
const unavailableLanguage = new RegExp(
  String.raw`\b(?:${[
    UNAVAILABLE_LANGUAGES,
    ...new Set(iso6391Names.map((name) => regexEscape(name) + String.raw`\w*`)),
  ].join('|')})\b`,
);
const unavailableEverywhere = new RegExp(unavailableLanguage.source, 'g');
/** The text with every language that is not an edition blanked. */
const withoutUnavailable = (text: string) =>
  text.replace(unavailableEverywhere, ' ');
const hasUnavailable = (text: string) => unavailableLanguage.test(text);
/** "which languages can I download it in": a question about the files, not the CV's content. */
const editionNoun =
  /\b(?:languages?|sprachen?|editions?|versions?|ausgaben?|fassungen?|varianten?)\b/;
const fileAvailability =
  /\b(?:download\w*|herunterlad\w*|herunter|available|verfuegbar\w*|offer\w*|anbiet\w*|angebot\w*|gibt es|exist\w*|erhaeltlich|get|receive|bekomme\w*|come|comes|written|geschrieben|vorhanden)\b/;
const contentWording =
  /\b(?:listed|aufgefuehrt|says|steht|stehen|mention\w*|speaks?|spricht|skills?|level|niveau|kenntnisse|fluent|fliessend)\b/;
const languageNoun = /\b(?:languages?|sprachen?)\b/;
/** "What languages is your CV in?": the preposition is left over at the end or front. */
const trailingPreposition = /\b(?:in|auf)$/;
const leadingPreposition = /^(?:in|auf)\s+(?:which|what|welche\w*)\b/;
const asksFileLanguage = (text: string) => {
  const words = text
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    languageNoun.test(words) &&
    !contentWording.test(words) &&
    (trailingPreposition.test(words) || leadingPreposition.test(words))
  );
};
const asksFileAvailability = (text: string) =>
  (editionNoun.test(text) &&
    fileAvailability.test(text) &&
    !contentWording.test(text)) ||
  asksFileLanguage(text);
/** A word an edition fragment ("in German", "but not the English one") may consist of. */
const FRAGMENT_FILLER_WORD =
  /^(?:in|auf|the|die|den|das|der|and|und|one|version|please|bitte|but|not|nor|only|aber|nicht|weder|noch|nur|pdf|english|englisch\w*|german|deutsch\w*|thanks|thank|you|danke|gern|gerne|ones|file|datei|edition|ausgabe|fassung|variante|okay|ok|then|dann|mal|lieber|rather|language|sprache)$/;
/** The extra words of a polite or pronominal follow-up ("Can I get it in German?"). */
const FOLLOW_UP_FILLER_WORD =
  /^(?:can|could|may|might|would|do|i|me|we|you|get|have|it|that|this|as|a|an|also|too|still|instead|actually|just|kann|kannst|koennte|koennten|darf|ich|mir|du|sie|haben|hast|bekommen|ihn|es|diesen|diese|dieses|als|ein|eine|einen|auch|doch|stattdessen|noch|eigentlich|vielleicht|moechte|haette|wuerde|zu|send|give|copy|mail|email|forward|share|provide|schick\w*|send\w*|geb\w*|gib\w*|kopie|exemplar|zukommen|lassen)$/;
/** True when every word of the text is edition-fragment filler. */
const onlyFragmentFiller = (text: string, polite = false) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .every(
      (word) =>
        FRAGMENT_FILLER_WORD.test(word) ||
        (polite && FOLLOW_UP_FILLER_WORD.test(word)),
    );
/** Sentences are separate requests: "Send me the CV. What does Timo do?" */
const sentenceBreak = /(?<=[.!?])\s+(?=\p{L})/u;
/** A second request after "and" that the shared clause split does not know. */
const extraBreak =
  /\s+(?:and|und)\s+(?=(?:also |auch |noch )?(?:send|schick|download|lade|explain|erkl|list|nenn|summari|fass)\w*\b)/i;
/** "…which languages are in it": a pronoun that stands for the file just named. */
const inItEn = /\b(?:in|on|from) (?:it|that|them)\b/i;
const itEn = /\bit\b/i;
const inItDe = /\b(?:darin|drin|daraus)\b/i;
/** The content of a CV: what it says, lists or how good a skill on it is. */
const factSignal =
  /\b(?:what|which|who|why|when|does|did|tell|summari[sz]e|summary|zusammenfassung|laut|according|study|studied|studiert|holes|gaps|luecken|weakness\w*|strength\w*|schwaech\w*|staerken|anything|was|wer|welche\w*|warum|wann|erzaehl\w*|fass\w*|\w*(?:level|niveau|languages|sprachen|sprachkenntnisse|kenntnisse|skills|erfahrung|experience|education|ausbildung|listed|aufgefuehrt|says|steht|stehen))\b/;
/** "the projects on your CV": the CV is where the content is. */
const contentOfCv =
  /\b(?:projects?|projekte\w*|certificates?|zertifikate?|internships?|praktika|degrees?|abschluesse?)\s+(?:on|in|from|of|auf|aus|im)\s+(?:(?:your|his|timo s|the|deinem|seinem|timos|dem)\s+)?(?:cv|resume|lebenslauf(?:e?s)?)\b/;
/** "…, sag mir: spricht Timo Englisch?": the lead-in is not part of the question. */
const questionLeadIn =
  /^(?:(?:please|bitte) )?(?:sag(?:e)? mir|tell me|let me know)\s*[,:]?\s+(?=(?:who|what|which|where|how|when|why|did|does|do|is|are|can|wer|was|wie|wo|wann|warum|welch\w*|spricht|sprichst|hat|ist|kann)\b)/i;

const ALL_FILES: readonly Locale[] = ['en', 'de'];

export type CvRequest = {
  /** Both files: the named edition first, otherwise the page's. */
  documents: Locale[];
  /** An edition the CV does not exist in was named: one line says so. */
  unavailable?: true;
  /** The turn asks which languages the file is in: one line answers it. */
  languages?: true;
  /**
   * The fact clauses of the turn, each ended explicitly so none runs into the
   * next; unset when the turn asks for nothing but the files.
   */
  fact?: string;
};

const asksContent = (text: string) =>
  factSignal.test(text) || contentOfCv.test(text);

const terminated = (text: string) => text.replace(/[.?!;\s]+$/, '') + '?';

/** The clause with a pronoun for the file just named replaced by the CV. */
const resolveFileReference = (clause: string) => {
  if (inItDe.test(clause)) return clause.replace(inItDe, 'im Lebenslauf');
  if (inItEn.test(clause)) return clause.replace(inItEn, 'in the CV');
  return clause.replace(itEn, 'the CV');
};

/** The editions named in the text, in the order they appear. */
const namedEditions = (text: string): Locale[] => {
  const rest = withoutUnavailable(text);
  return ALL_FILES.map((file) => ({
    file,
    at: rest.search(file === 'en' ? english : german),
  }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ file }) => file);
};

/**
 * What a turn that mentions the CV offers: both files (the named edition
 * first, else the page's) plus the fact clauses that are not about the file.
 * Returns null when no clause mentions the CV, so a reply-only language
 * switch ("answer in German") offers nothing.
 */
export function cvRequest(
  question: string,
  pageLocale: Locale,
): CvRequest | null {
  const parts = questionClauses(question).flatMap((part) =>
    part.split(sentenceBreak).flatMap((sentence) => sentence.split(extraBreak)),
  );
  const asked: string[] = [];
  const offerText: string[] = [];
  const requestText: string[] = [];
  let asksLanguages = false;
  const factTexts: string[] = [];
  let previousWasFile: boolean = false;
  for (const clause of parts) {
    // A reply-language preference inside the turn is neither a file nor a fact.
    if (replyLanguageSwitch(clause)) continue;
    const text = normalize(clause);
    const mentionsCv = cv.test(text);
    const isFact: boolean = mentionsCv
      ? asksContent(text.replace(editionOfAll, ' ')) &&
        !asksFileAvailability(text)
      : !(
          previousWasFile &&
          (english.test(text) || german.test(text)) &&
          onlyFragmentFiller(text)
        );
    if (mentionsCv || !isFact) offerText.push(text);
    if (!isFact) requestText.push(text);
    if (
      mentionsCv &&
      !isFact &&
      languageNoun.test(text.replace(editionOfAll, ' '))
    )
      asksLanguages = true;
    if (isFact && clause.trim()) {
      const said = clause.trim().replace(questionLeadIn, '');
      factTexts.push(
        !mentionsCv && previousWasFile ? resolveFileReference(said) : said,
      );
    }
    previousWasFile = mentionsCv && !isFact;
    asked.push(text);
  }
  if (!asked.some((text) => cv.test(text))) return null;
  const mentioned = offerText.join(' ');
  const named = namedEditions(mentioned);
  const first = named.length ? named : [pageLocale];
  const documents = [
    ...first,
    ...ALL_FILES.filter((file) => !first.includes(file)),
  ];
  const fact = factTexts
    .map((text, index) =>
      index < factTexts.length - 1 ? terminated(text) : text,
    )
    .join(' ');
  return {
    documents,
    ...(hasUnavailable(requestText.join(' '))
      ? { unavailable: true as const }
      : {}),
    ...(asksLanguages ? { languages: true as const } : {}),
    ...(fact ? { fact } : {}),
  };
}

/**
 * A short edition follow-up right after the files were offered ("The German
 * one, please", "In Danish, please"): every word is edition filler or a
 * language, and at least one language is named. Without the preceding offer
 * (the caller's knowledge) such a line is not a CV request at all.
 */
export function editionFollowUp(
  question: string,
  pageLocale: Locale,
): CvRequest | null {
  const text = normalize(question).replace(/[^\p{L}\s]/gu, ' ');
  const rest = withoutUnavailable(text);
  const named = namedEditions(text);
  const unavailable = hasUnavailable(text);
  if (!named.length && !unavailable) return null;
  if (!onlyFragmentFiller(rest, true)) return null;
  const first = named.length ? named : [pageLocale];
  return {
    documents: [...first, ...ALL_FILES.filter((file) => !first.includes(file))],
    ...(unavailable ? { unavailable: true as const } : {}),
  };
}
