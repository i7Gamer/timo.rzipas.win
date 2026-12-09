import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import { replyLanguageSwitch } from './conversation';
import { questionClauses } from './reviewed-questions';

const cv =
  /\b(?:cvs?|resumes?|lebenslauf(?:e?s)?|lebenslaeufe\w*|curriculum vitae)\b/;
/** The adjective endings of a German language name ("deutsch" + "en"). */
const INFLECTION = '(?:e|en|er|es|em)?';
const english = new RegExp(String.raw`\b(?:english|englisch${INFLECTION})\b`);
const german = new RegExp(String.raw`\b(?:german|deutsch${INFLECTION})\b`);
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
]
  .join('|')
  .replaceAll(String.raw`\w*`, INFLECTION);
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
/** German names take the adjective endings; English names are the adjective. */
const iso6391Names = LANGUAGE_NAME_LOCALES.flatMap((locale) => {
  const display = new Intl.DisplayNames(locale, {
    type: 'language',
    fallback: 'none',
  });
  return LETTER_CODES.flatMap((first) =>
    LETTER_CODES.map((second) => display.of(first + second)),
  ).map((name) => ({ locale, name }));
})
  // "Norwegian (Bokmål)": the qualifier is not part of what a visitor types.
  .map(({ locale, name }) => ({
    locale,
    name: normalize(name ?? '')
      .replace(/\s*\(.*$/, '')
      .trim(),
  }))
  .filter(({ name }) => name && !isEditionName(name));
const otherLanguage = [
  UNAVAILABLE_LANGUAGES,
  ...new Set(
    iso6391Names.map(
      ({ locale, name }) =>
        regexEscape(name) + (locale === 'de' ? INFLECTION : ''),
    ),
  ),
].join('|');
/** "German-language", "German language", "englischsprachigen": the compact adjective. */
const COMPACT_SUFFIX = String.raw`(?:sprachig\w*|[\s-]language)?`;
const languageMention = new RegExp(
  String.raw`\b(?:(?<other>${otherLanguage})|(?<en>english|englisch${INFLECTION})|(?<de>german|deutsch${INFLECTION}))${COMPACT_SUFFIX}\b`,
  'g',
);

type LanguageKind = Locale | 'other';
type LanguageMention = {
  start: number;
  end: number;
  kind: LanguageKind;
  /** The language a translation request asks for, not the one it starts from. */
  destination?: true;
  /** The language a translation request starts from: it never leads the files. */
  source?: true;
};
const mentionsOf = (text: string): LanguageMention[] =>
  [...text.matchAll(languageMention)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind: match.groups?.other ? 'other' : match.groups?.en ? 'en' : 'de',
  }));

/** Words that join languages into one slot: "English and the German". */
const LANGUAGE_JOINER =
  /^(?:[\s,&]|and|und|or|oder|the|a|an|den|die|das|der|dem|ein|eine|einen)*$/;
/** "in German", "auf Dänisch": the language is what the file is in. */
const slotBefore = /\b(?:in|auf)\s+$/;
/** "the German CV/one/version…": the language is the file's edition. */
const EDITION_NOUN = String.raw`(?:cvs?|resumes?|lebenslauf(?:e?s)?|lebenslaeufe\w*|curriculum vitae|ones?|versions?|editions?|copy|copies|files?|pdfs?|ausgabe\w*|fassung\w*|variante\w*|kopie\w*|datei\w*|exemplar\w*|version\w*)`;
const EDITION_MODIFIER = String.raw`(?:pdf|word|full|short|latest|current|new|updated|complete|aktuell\w*|neu\w*|kurz\w*|vollstaendig\w*|komplett\w*|ausfuehrlich\w*)`;
const slotAfter = new RegExp(
  String.raw`^\s+(?:${EDITION_MODIFIER}\s+)?${EDITION_NOUN}\b`,
);
/** A translation request names the file's language: "translate it into Japanese", "ins Japanische". */
const TRANSLATION = /\b(?:translat\w*|uebersetz\w*)\b/;
const ARTICLE = String.raw`(?:(?:a|an|the|eine[nrms]?|die|das|den|dem|der)\s+)?`;
const translatedInto = new RegExp(
  String.raw`\b(?:into|to|ins|in|auf|nach|zu)\s+${ARTICLE}$`,
);
/** "from English", "von Englisch", "aus dem Englischen": where the translation starts. */
const translatedFrom = new RegExp(
  String.raw`\b(?:from|von|vom|aus)\s+${ARTICLE}$`,
);
const translationOf = /^\s+(?:translations?|uebersetzung\w*)\b/;

/**
 * The languages that fill an edition slot. A language that describes an
 * audience ("our German team", "eine englische Firma", "French office") fills
 * none. With `everything` every mention is a slot: a fragment made only of
 * edition filler ("The German one, please") has nothing else to describe.
 */
const editionSlots = (text: string, everything = false): LanguageMention[] => {
  const mentions = mentionsOf(text);
  const groups: LanguageMention[][] = [];
  for (const mention of mentions) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (
      group &&
      previous &&
      LANGUAGE_JOINER.test(text.slice(previous.end, mention.start))
    )
      group.push(mention);
    else groups.push([mention]);
  }
  const translating = TRANSLATION.test(text);
  return groups.flatMap((group) => {
    const before = text.slice(0, group[0].start);
    const after = text.slice(group.at(-1)!.end);
    const destination =
      translating && (translatedInto.test(before) || translationOf.test(after));
    const source = translating && !destination && translatedFrom.test(before);
    const slot =
      everything ||
      destination ||
      source ||
      slotBefore.test(before) ||
      slotAfter.test(after);
    return slot
      ? group.map((mention) => ({
          ...mention,
          ...(destination ? { destination: true as const } : {}),
          ...(source ? { source: true as const } : {}),
        }))
      : [];
  });
};
/** The named editions in order of mention; a translation's destination first. */
const editionOrder = (slots: readonly LanguageMention[]): Locale[] => {
  const seen: Locale[] = [];
  const ordered = [
    ...slots.filter(({ destination }) => destination),
    ...slots.filter(({ destination, source }) => !destination && !source),
  ];
  for (const { kind } of ordered)
    if (kind !== 'other' && !seen.includes(kind)) seen.push(kind);
  return seen;
};
const hasOther = (slots: readonly LanguageMention[]) =>
  slots.some(({ kind }) => kind === 'other');
const withoutLanguages = (text: string) => text.replace(languageMention, ' ');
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
/**
 * The words of a translation request itself: "translate it into", "ins …
 * uebersetzen", the bounded polite "for me" / "fuer mich" and the "or" that
 * joins destinations ("German or French").
 */
const TRANSLATION_WORD =
  /^(?:translat\w*|uebersetz\w*|into|to|ins|nach|from|von|vom|aus|dem|for|fuer|mich|or|oder)$/;
/** True when every word of the text is edition-fragment filler. */
const onlyFragmentFiller = (
  text: string,
  polite = false,
  translation = false,
) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .every(
      (word) =>
        FRAGMENT_FILLER_WORD.test(word) ||
        (polite && FOLLOW_UP_FILLER_WORD.test(word)) ||
        (translation && TRANSLATION_WORD.test(word)),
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
  const slots: LanguageMention[] = [];
  const requestSlots: LanguageMention[] = [];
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
    // A fragment of edition filler ("the German one") has no audience to bind.
    const clauseSlots = editionSlots(text, !mentionsCv && !isFact);
    if (mentionsCv || !isFact) slots.push(...clauseSlots);
    if (!isFact) requestSlots.push(...clauseSlots);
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
  const named = editionOrder(slots);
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
    ...(hasOther(requestSlots) ? { unavailable: true as const } : {}),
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
  const rest = withoutLanguages(text);
  const slots = editionSlots(text, true);
  const named = editionOrder(slots);
  const unavailable = hasOther(slots);
  // A translation's source alone ("from English") still names the file.
  if (!slots.length) return null;
  if (!onlyFragmentFiller(rest, true, TRANSLATION.test(text))) return null;
  const first = named.length ? named : [pageLocale];
  return {
    documents: [...first, ...ALL_FILES.filter((file) => !first.includes(file))],
    ...(unavailable ? { unavailable: true as const } : {}),
  };
}
