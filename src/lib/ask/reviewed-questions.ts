import type { Locale } from '../../i18n';
import {
  CV_OVERVIEW_IDS,
  expandedSummaries,
  facts,
  EXTENDED_PITCH_IDS,
  MAX_CLAIMS,
  normalize,
  PROJECT_OVERVIEW_IDS,
  sources,
  sourcePage,
  SUMMARY_WORD_TARGET,
  WORK_EXPERIENCE_IDS,
  wordCountSummaries,
  type MissingDetail,
} from './catalog.ts';
import { acknowledgement, removeChatPrefix, type ChatTurn } from './history.ts';
import { coversReasonAndPremise } from './evidence-rule.ts';
import { unrecordedDetail } from './recorded-details.ts';
import { establishesRelation } from './requested-attribute.ts';
import { canonicalSubjects, withCanonicalNames } from './subjects.ts';
import { isSingleTypo } from './spelling.ts';
import { shownFactIds } from './turn-subject.ts';
import {
  answerTopic,
  continuationOf,
  summaryFactIds,
  interleaveFacts,
  topicContinuations,
  topicLongerSummary,
  topicSelection,
} from './topics.ts';

type ReviewedAnswer = {
  ids: readonly string[];
  /** A broad topic overview: one fact represents it in a compound answer. */
  broad?: true;
  partial?: true;
  missing?: MissingDetail;
  preferModel?: true;
  /**
   * Matched on keywords, so it answers only when its facts support the
   * requested attribute. `requests` lists nouns the route itself answers.
   */
  keyword?: { requests: readonly string[] };
};

const keywordRoute = (
  id: string,
  requests: readonly string[] = [],
): ReviewedAnswer => ({ ids: [id], keyword: { requests } });

/**
 * Whether a reviewed answer lacks what the clause asks: a detail kind its
 * facts never state, or, for a keyword route, an unsupported attribute.
 */
function lacksRequest(terms: string, answer: ReviewedAnswer) {
  return (
    unrecordedDetail(terms, answer.ids) ||
    Boolean(
      answer.keyword &&
      (!establishesRelation(terms, answer.ids, answer.keyword.requests) ||
        !coversReasonAndPremise(terms, answer.ids)),
    )
  );
}

const spotifyTracker = /\b(?:spotify ?tracker|spotify stats tracker)\b/;
const lastFm = /\blast fm\b/;
const tutto = /\btutto\b/;
const otto = /\b(?:ask otto|otto|coach|spielhilfe)\b/;
const stadler = /\bstadler\b/;
const hearthcoil = /\bhearthcoil\b/;
const myspeed = /\bmyspeed\b/;
const carini = /\bcarini\b/;

// The reviewed implementation-stack fact of each project that has one. A
// project without an entry has no recorded language and never routes.
const STACK_FACTS: readonly { name: RegExp; id: string }[] = [
  { name: spotifyTracker, id: 'spotify-python' },
  { name: myspeed, id: 'myspeed-stack' },
  { name: tutto, id: 'tutto-stack' },
];
const PROJECT = '(?:the )?(?<project>[a-z0-9]+(?: [a-z0-9]+){0,2}?)(?: fork)?';
const LANGUAGE = '(?:(?:backend|programming|implementation) )?';
const GERMAN_LANGUAGE = '(?:backend )?(?:programmier)?sprache';
// Whole-question forms only: any extra scope word ("on windows", "for the app")
// fails the match, so an undocumented qualifier never reaches the stack fact.
const languageQuestions = [
  `(?:what|which) ${LANGUAGE}language does ${PROJECT} use`,
  `(?:what|which) ${LANGUAGE}language is ${PROJECT} (?:written in|built (?:with|in))`,
  `in (?:what|which) ${LANGUAGE}language is ${PROJECT} (?:written|built)`,
  `what is the ${LANGUAGE}language of ${PROJECT}`,
  `(?:what|which) language is ${PROJECT} backend (?:written in|built (?:with|in))`,
  `in (?:what|which) language is ${PROJECT} backend (?:written|built)`,
  `(?:what|which) language is the backend of ${PROJECT} (?:written in|built (?:with|in))`,
  `welche ${GERMAN_LANGUAGE} (?:verwendet|nutzt|benutzt) ${PROJECT}`,
  `in welcher ${GERMAN_LANGUAGE} ist ${PROJECT} (?:geschrieben|gebaut|entwickelt)`,
  `mit welcher ${GERMAN_LANGUAGE} wurde ${PROJECT} (?:gebaut|geschrieben|entwickelt)`,
  `in welcher sprache ist das backend (?:von|des) ${PROJECT} (?:geschrieben|gebaut|entwickelt)`,
  `welche sprache (?:verwendet|nutzt|benutzt) das backend (?:von|des) ${PROJECT}`,
].map((form) => new RegExp(`^${form}$`));
const monthlyBilling = /\b(?:monthly (?:billing|invoicing)|monatsabrechnung)\b/;
const forecast = /\b(?:predict\w*|forecast\w*|vorhersag\w*|prognostiz\w*)\b/;
const genreCount =
  /\b(?:how many genres|number of genres|wie viele genres|anzahl der genres)\b/;
const kniffel = /\bkniffel\b/;

const plainMoreQuestion =
  /^(?:(?:that ?s the same(?: again)?|you already said that|das hast du schon gesagt) )?(?:(?:can you )?tell me more|(?:anything|any|what) (?:else|more)|(?:any |some )?(?:more|other|further|additional) (?:details?|information|infos?|reasons?|examples?|points?|arguments?|things?|strengths?)|more|mehr|erzaehl mir mehr|(?:und )?sonst noch|(?:sonst )?noch (?:etwas|was|mehr)|(?:noch )?(?:mehr|weitere|andere) (?:details|infos|gruende|beispiele|punkte|argumente|staerken))$/;
const shortExpansion =
  /^(?:(?:please )?(?:a bit |a little )?(?:longer|more detail(?:ed)?)(?: please)?|(?:bitte )?(?:etwas )?(?:laenger|ausfuehrlicher)(?: bitte)?)$/;
export const moreQuestion = new RegExp(
  plainMoreQuestion.source + '|' + shortExpansion.source,
);

export function asksAboutAICoding(terms: string) {
  return (
    /\b(?:ai|ki|llm|sprachmodell|artificial intelligence|kuenstliche intelligenz|claude|codex)\b/.test(
      terms,
    ) &&
    /\b(?:code|coded|coding|programming|wrote|written|geschrieben|programmier\w*|develop\w*|entwickl\w*|implement\w*|build|built|bauen|gebaut)\b/.test(
      terms,
    )
  );
}

/** Whether a reviewed answer is partial, by its route or one of its facts. */
function labelsGap(answer: ReviewedAnswer) {
  return Boolean(
    answer.partial ||
    answer.missing ||
    answer.ids.some((id) => facts.find((fact) => fact.id === id)?.partial),
  );
}

/** A reviewed single-fact route, unless it lacks a detail the question asks. */
export function reviewedFactId(terms: string) {
  const id = matchedReviewedFactId(terms);
  return id && !unrecordedDetail(terms, [id]) ? id : undefined;
}

function matchedReviewedFactId(terms: string) {
  if (spotifyTracker.test(terms) && lastFm.test(terms)) {
    const purpose = terms
      .replace(spotifyTracker, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      /^(?:why (?:does )?use last fm|what does last fm (?:add|contribute|provide)(?: (?:to|for)(?: the)?)?|what role does last fm play in|warum (?:nutzt|verwendet) last fm|wozu dient last fm(?: bei| in)?)$/.test(
        purpose,
      )
    )
      return 'spotify-enrichment';
  }

  if ((tutto.test(terms) || /\bask otto\b/.test(terms)) && otto.test(terms)) {
    const move = terms
      .replace(/\b(?:in|bei) tutto\b/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      /^(?:how does (?:ask otto|otto|the coach) (?:(?:calculate|choose|work out) (?:its recommendations?|a move|its suggested move)|decide (?:which move to recommend|what to suggest))|wie (?:berechnet|ermittelt|waehlt) (?:ask otto|otto|die spielhilfe) (?:seine empfehlungen|einen zugvorschlag|einen zug))$/.test(
        move,
      )
    )
      return 'tutto-coach';
  }

  const work = terms
    .replace(/\b(?:at|bei) stadler\b/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /^(?:what (?:(?:did (?:timo|he|you) (?:build|make|develop))|(?:has (?:timo|he) built)|have you built) with (?:c sharp and sql|sql and c sharp)|was hat (?:timo|er) mit (?:c sharp und sql|sql und c sharp) (?:entwickelt|gebaut|programmiert))$/.test(
      work,
    )
  )
    return 'stadler-plugins';
}

const petTopic = /\b(?:pets?|cats?|haustiere?|katzen?)\b/;
const catName = /\b(?:rudi|georgi|benji)\b/;
const petDetails = /\b(?:breeds?|colou?rs?|coats?|rassen?|fell\w*|farben?)\b/;
const petNames = /\b(?:names?|called|heiss\w*|namen?)\b/;
const petKinds =
  /^(?:what kind(?: of)?(?: (?:cats?|pets?)(?: does (?:he|timo) have)?)?|what kind are they|was fuer(?: (?:katzen|haustiere)(?: hat (?:er|timo))?)?|welche art (?:katzen|haustiere))$/;
const petSex =
  /\b(?:male|female|boys?|girls?|sex|gender|maennlich\w*|weiblich\w*|kater|geschlecht)\b/;
const exactBreed =
  /\b(?:exact|exactly|registered|subtype|genaue[rns]?|registriert\w*|zuchttyp)\b/;
const unsupportedPetDetail =
  /\b(?:photos?|pictures?|images?|videos?|fotos?|bilder?|ages?|how old|wie alt|living arrangements|adopt\w*|tierarzt\w*|medicat\w*)\b/;

export function hasPetSubject(terms: string) {
  return petTopic.test(terms) || catName.test(terms);
}

export const PET_DETAIL_IDS = [
  'about.cats.rudi',
  'about.cats.georgi',
  'about.cats.benji',
] as const;

export { WORK_EXPERIENCE_IDS };

export function asksAboutOtherCats(terms: string) {
  return /^(?:(?:what (?:are|about) )?(?:(?:colou?rs?|coats?|breeds?) (?:of )?)?(?:the )?other (?:two|2)(?: (?:cats|pets))?|(?:(?:welche )?(?:farben?|fellfarben?|rassen?) (?:haben |der )?)?(?:die )?anderen (?:zwei|2)(?: katzen)?)$/.test(
    terms,
  );
}

export function isShortPetFollowUp(terms: string) {
  return (
    /^(?:names?|their names|called|colou?rs?|coats?|breeds?|namen?|ihre namen|farben?|fellfarben?|rassen?|sex|gender|geschlecht)$/.test(
      terms,
    ) ||
    petKinds.test(terms) ||
    (petSex.test(terms) &&
      /\b(?:they|he|she|sie|er|all three|alle drei)\b/.test(terms)) ||
    asksAboutOtherCats(terms)
  );
}

function asksPetDetails(terms: string) {
  return /^(?:(?:(?:any|some|more) (?:details?|information)|tell me more) (?:about|on) (?:timo s |his |the )?(?:cats?|pets?)|(?:more details|anything else|tell me more) (?:pets?|cats?)|(?:mehr|weitere|irgendwelche) (?:details|infos?|informationen) (?:ueber|zu) (?:timos |seine[nr]? |den )?(?:katzen?|haustiere?n?)|(?:mehr details|noch etwas) (?:katzen?|haustiere?))$/.test(
    terms,
  );
}

const englishWorkSummary =
  /^(?:(?:(?:can|could|would) you )?(?:please )?(?:(?:give me|show me|provide(?: me)?) (?:a |an )?(?:brief |quick )?(?:summary|overview|rundown) of|summari[sz]e|sum up)|(?:a )?(?:summary|overview) of) (?:his |your |timo s )?(?:work(?: experience)?|professional experience|career(?: history)?)$/;
const germanWorkSummary =
  /^(?:(?:(?:gib mir|erstelle(?: mir)?|zeig mir) )?(?:eine )?(?:kurze )?(?:zusammenfassung|uebersicht) (?:(?:von|ueber) )?(?:seiner |seine |seinen |timos |deine[rn]? )?(?:arbeit|berufserfahrung|beruflichen werdegang)|fass(?:e)? (?:mir )?(?:seine |timos |deine )?(?:arbeit|berufserfahrung) zusammen)$/;

const jobTitles =
  /^(?:(?:what|which) (?:jobs?|roles?|positions?|job titles?) (?:did|does|has|have) (?:timo|he|you) (?:have|had|hold|held)|(?:what|which) (?:were|are) (?:his|timo s|your) (?:roles?|job titles?)|welche (?:rollen?|stellen|positionen) (?:hatte|hat|hattest|hast) (?:timo|er|du))$/;

const educationOverview =
  /^(?:(?:tell me about |what is |what s )?(?:his |timo s |your )?education(?:al background)?|what did (?:timo|he|you) study|(?:timos |seine )?ausbildung|was hat (?:er|timo) studiert)$/;
const educationProjects =
  /^(?:education projects|what else about (?:his|timo s|your) education|(?:what|which) projects did (?:he|timo|you) (?:build|do) (?:during (?:his|your) studies|at school)|projekte waehrend (?:der|seiner) ausbildung)$/;
const leisure =
  /^(?:(?:timo s |his )?(?:leisure|hobbies|spare time|freizeit)|what does (?:he|timo) do (?:for fun|in his (?:spare|free) time)|was macht (?:er|timo) in seiner freizeit)$/;
const homelabMotivation =
  /^(?:homelab motivation|motivation (?:for|fuer) (?:the |his |timos )?home ?lab|why (?:(?:does|did) (?:timo|he)|do you) (?:self host|run (?:a|his|your) home ?lab)|warum (?:betreibt (?:timo|er) (?:ein|sein) home ?lab|hostet (?:timo|er) selbst))$/;
const hiring =
  /^(?:why (?:should|would) (?:i|we) hire (?:him|you|timo(?: rzipa)?)|warum sollte(?:n)? (?:ich|wir) (?:ihn|dich|timo(?: rzipa)?) einstellen)$/;
const perks = /^(?:perks|vorteile|benefits)$/;
const publicTimeline =
  /^(?:(?:no )?(?:info|information) (?:about|for) |what (?:happened|did (?:timo|he) do|was (?:timo|he) doing) (?:in|from) |(?:keine )?(?:infos?|informationen) (?:zu|ueber) |was (?:machte|tat) (?:er|timo) (?:von|zwischen) )?2015 (?:to |and |bis |und )?2016$/;
const setbacks =
  /^(?:anything that did not work out|what did not work out (?:on his projects|in his work)|(?:any|a) documented project setback|was hat bei seinen projekten nicht funktioniert)(?: (?:and |und )?(?:any )?(?:gaps?|holes?) in (?:his |the )?(?:cv|resume))?$/;
const cvGaps =
  /\b(?:(?:gaps?|holes?) in (?:(?:his|your|timo s|the) )?(?:cv|resume)|luecken? im lebenslauf)\b/;
const personalJudgment =
  /^(?:(?:what are |tell me )?(?:all )?(?:the )?(?:his |timo s )?(?:personal )?(?:flaws|weaknesses|weak points|negatives|negative (?:things|traits)|downsides)(?: (?:about|of) (?:hiring )?(?:him|timo(?: rzipa)?))?|(?:(?:anything else |any )?more )?negative(?:s)?|(?:was sind )?(?:seine |timos )?(?:schwaechen|negative eigenschaften|nachteile))$/;
const maintainerReview =
  /^(?:what did (?:the |its )?maintainer (?:question|flag) (?:in|about|during) |was (?:hinterfragte|beanstandete) (?:der|die) maintainer(?:in)? (?:bei|beim|an) )/;
const clauseConnector = '(?:and|also|und|sowie|ausserdem|außerdem)';
const independentClause =
  '(?:who|what|which|where|how|when|why|did|does|do|is|are|was|were|can|could|has|have|any (?:holes?|gaps?)|explain|summari[sz]e|(?:tell|show|give) me|wer|wie|wo|woran|wofür|wofuer|womit|spricht|sprichst|wann|warum|welch\\p{L}*|hat|gibt|ist|kann|besitzt|hatte|sind|war|waren|wird|werden|wurde|wurden|lief|liefen|laeuft|läuft|gab|dauerte|funktionierte|testete|schrieb|darf|muss|soll|sollte|auf welchem|lücken|erkl(?:ä|ae)r(?:e)?|(?:gib|zeig|erzähl|sag)(?:e)? mir)\\b';
const sentenceBoundary = /[?!;]\s*(?=\p{L})/u;
const periodBoundary =
  /(?<!\b(?:e\.g|i\.e|z\.\s*b|u\.\s*a|dr|prof|mr|mrs|ms|bzw|usw|ca|etc|no))\.\s+/u;
const clauseBoundary = new RegExp(
  sentenceBoundary.source +
    '|' +
    periodBoundary.source +
    '(?=(?:' +
    clauseConnector +
    '\\s+)?' +
    independentClause +
    ')' +
    '|(?:,\\s*|\\s+)' +
    clauseConnector +
    '\\s+(?=' +
    independentClause +
    ')',
  'iu',
);
const leadingConnector = new RegExp(
  '^' + clauseConnector + '\\s+(?=' + independentClause + ')',
  'iu',
);
const openingContext = /^(?:in (?!which\b|what\b)|im |assuming\b|given\b)/iu;
const embeddedRequest = new RegExp(',\\s*(?=' + independentClause + ')', 'iu');

export function questionClauses(question: string) {
  const clauses = question
    .split(clauseBoundary)
    .map((clause, index) =>
      index ? clause.trim().replace(leadingConnector, '') : clause.trim(),
    )
    .filter(
      (clause, index) =>
        !index ||
        !/^(?:please|thanks|thank you|bitte|danke)$/.test(normalize(clause)),
    );
  const [opening, request, ...later] = clauses;
  // The scenario in “In the test, … . What should Otto do?” qualifies the request.
  if (
    opening &&
    request &&
    openingContext.test(opening) &&
    !embeddedRequest.test(opening) &&
    question.trimStart().slice(opening.length).trimStart().startsWith('.')
  )
    return [opening + '. ' + request, ...later];
  return clauses;
}

/**
 * "Which languages are listed on the CV?", "Zeig mir Timos Englischniveau im
 * deutschen Lebenslauf": a question about the spoken languages the CV states.
 * It is a fact question (never a download) answered from the one
 * spoken-languages fact, shared by the browser index and the gateway. It stays
 * apart from programming languages and from the languages a file exists in.
 */
const CV_WORD = String.raw`(?:cv|resume|lebenslauf)`;
const SPOKEN_TOPIC = String.raw`(?:languages?|sprachen|sprachkenntnisse|(?:english|german|englisch|deutsch)\w*(?: language)? (?:level|proficiency|skills?|niveau|kenntnisse)|(?:english|german|englisch|deutsch)(?:level|niveau|kenntnisse))`;
/** Programming languages and the files themselves are another question. */
const OTHER_TOPIC = String.raw`(?:programm\w*|coding|code|markup|scripting|framework\w*|stack|available|verfuegbar\w*|download\w*|herunter\w*|pdf|files?|datei\w*|written|geschrieben|verfasst|originally|original\w*|urspruenglich\w*|translated|uebersetzt\w*)`;

const cvLanguageFact = new RegExp(
  String.raw`^(?=.*\b${CV_WORD}\b)(?=.*\b${SPOKEN_TOPIC}\b)(?!.*\b${OTHER_TOPIC}\b)`,
);

/** `terms` is a normalized question (lower case, punctuation removed). */
export const asksCvLanguages = (terms: string): boolean =>
  cvLanguageFact.test(terms);

/**
 * "Which projects are on your CV?", "Welche Projekte stehen in deinem
 * Lebenslauf?": what the CV lists, not a file request. The project overview
 * answers it for the same reason it answers "Which projects are there?".
 */
const cvProjects = new RegExp(
  String.raw`^(?:(?:which|what) projects (?:are|were) (?:listed |included |mentioned )?(?:on|in) (?:(?:your|his|timo s|the) )?${CV_WORD}|welche projekte (?:stehen|sind (?:aufgefuehrt|genannt|enthalten)|werden (?:genannt|aufgefuehrt)) (?:in|auf) (?:(?:deinem|seinem|timos|dem) )?${CV_WORD}|(?:(?:please|bitte) )?(?:show|list|name|zeig|nenn|liste?)\w*(?: me| mir)?(?: all| alle)? (?:the |die )?projects? (?:on|in|from) (?:(?:your|his|timo s|the) )?${CV_WORD}|(?:(?:please|bitte) )?(?:zeig|nenn|liste?)\w*(?: mir)?(?: alle)? (?:die )?projekte (?:in|auf|aus) (?:(?:deinem|seinem|timos|dem) )?${CV_WORD})$`,
);
/** The same question with the CV as the subject ("Which projects does your CV list?"). */
const CV_OWNER = String.raw`(?:(?:your|his|timo s|the|deinem|dein|seinem|sein|timos|dem|der) )?`;
const cvProjectsAsSubject = new RegExp(
  String.raw`^(?:(?:which|what) projects (?:does|did) ${CV_OWNER}${CV_WORD} (?:list|mention|name|show|include|contain)|(?:which|what) projects (?:are |were )?(?:named|listed|mentioned|shown) (?:on|in) ${CV_OWNER}${CV_WORD}|what projects does (?:timo|he|you) (?:list|mention|name|show) (?:on|in) ${CV_OWNER}${CV_WORD}|${CV_WORD} projects|projects (?:on|in) ${CV_OWNER}${CV_WORD}|projekte (?:im|auf dem|in dem) ${CV_WORD}|welche projekte (?:nennt|listet|zeigt|enthaelt|beinhaltet) ${CV_OWNER}${CV_WORD}(?: auf)?|${CV_WORD} projekte)$`,
);
export const asksCvProjects = (terms: string): boolean =>
  cvProjects.test(terms) || cvProjectsAsSubject.test(terms);

const shortPitchEn =
  /^(?:(?:give|write|show) me )?(?:an? )?(?:(?:short|quick|brief) )?(?:pitch|intro(?:duction)?|bio) (?:about|on|for) (?:him|timo(?: rzipa)?)$/;
const shortPitchDe =
  /^(?:(?:stell(?:e)? )?timo kurz vor|(?:ein )?kurzprofil (?:zu|von|ueber) timo)$/;
const extendedPitchEn =
  /^(?:(?:give|write|show) me )?(?:a )?(?:(?:good|nice|clear) )?(?:200 word (?:pitch|intro(?:duction)?|bio) (?:about|on|for) (?:him|timo(?: rzipa)?)|(?:pitch|intro(?:duction)?|bio) (?:about|on|for) (?:him|timo(?: rzipa)?) (?:in|of) (?:about |around )?200 words)$/;
const extendedPitchDe =
  /^(?:schreib(?:e)? mir )?(?:einen? )?(?:guten? )?(?:pitch|kurzprofil|vorstellung) (?:ueber|zu|von) timo (?:in|mit) (?:etwa |rund )?200 woerter[n]?$/;
const pitchLengthEn =
  /^(?:this|that|it) (?:is not|isn t|was not|wasn t) (?:about )?200 words$/;
const pitchLengthDe = /^(?:das|es) (?:sind|waren) keine 200 woerter$/;
const profilePitch = new RegExp(
  shortPitchEn.source + '|' + shortPitchDe.source,
);
const extendedPitch = new RegExp(
  extendedPitchEn.source + '|' + extendedPitchDe.source,
);
const pitchLengthCorrection = new RegExp(
  pitchLengthEn.source + '|' + pitchLengthDe.source,
);

const englishWordCount =
  '(?:(?:about|around|roughly|approximately) )?' +
  SUMMARY_WORD_TARGET +
  ' words?';
const germanWordCount =
  '(?:(?:etwa|rund|ungefaehr|circa|ca) )?' +
  SUMMARY_WORD_TARGET +
  ' woerter[n]?';
const summaryNounEn = '(?:summary|overview) (?:about|of|on) ';
const summaryNounDe = '(?:zusammenfassung|uebersicht) (?:ueber|von|zu) ';
const wordCountSummaryEn = new RegExp(
  '^(?:(?:can|could|would) you )?(?:please )?(?:write(?: me)? |give me |provide(?: me)? )?(?:an? )?(?:' +
    englishWordCount +
    ' ' +
    summaryNounEn +
    '(.+?)|' +
    '(?:' +
    summaryNounEn +
    '|summari[sz]e )(.+?) in ' +
    englishWordCount +
    ')(?: please)?$',
);
const wordCountSummaryDe = new RegExp(
  '^(?:bitte )?(?:(?:schreib(?:e)?|gib|erstell(?:e)?)(?: mir)? )?(?:eine )?(?:' +
    germanWordCount +
    ' ' +
    summaryNounDe +
    '(.+?)|' +
    summaryNounDe +
    '(.+?) (?:in|mit) ' +
    germanWordCount +
    ')(?: bitte)?$',
);

function wordCountSummary(terms: string) {
  const english = wordCountSummaryEn.exec(terms);
  const match = english ?? wordCountSummaryDe.exec(terms);
  if (!match) return;
  const locale: Locale = english ? 'en' : 'de';
  const subject = match[1] ?? match[2];
  const topic = subject.replace(
    /^(?:all |alle )?(?:(?:timo ?s|his|your|the|sein(?:e[rmns]?)?|dein(?:e[rmns]?)?|der|die) )?/,
    '',
  );
  if (/^(?:timo(?: rzipa)?|him|ihn)$/.test(subject))
    return { locale, ids: wordCountSummaries.profile };
  if (/^(?:cv|resume|curriculum vitae|lebenslauf(?:s)?)$/.test(topic))
    return { locale, ids: wordCountSummaries.cv };
  if (
    /^(?:work(?: experience)?|professional experience|career(?: history)?|arbeit|berufserfahrung|berufliche[nr] werdegang)$/.test(
      topic,
    )
  )
    return { locale, ids: wordCountSummaries.work };
  if (/^(?:projects|projekte[n]?)$/.test(topic))
    return { locale, ids: wordCountSummaries.projects };
  if (
    /^(?:(?:work|career) and (?:his )?projects|projects and (?:his )?(?:work|career)|arbeit und (?:seine )?projekte|projekte und (?:seine )?arbeit)$/.test(
      topic,
    )
  )
    return { locale, ids: wordCountSummaries.workAndProjects };
}

export function pitchQuestionLocale(terms: string): Locale | undefined {
  const summary = wordCountSummary(terms);
  if (summary) return summary.locale;
  if (
    shortPitchEn.test(terms) ||
    extendedPitchEn.test(terms) ||
    pitchLengthEn.test(terms)
  )
    return 'en';
  if (
    shortPitchDe.test(terms) ||
    extendedPitchDe.test(terms) ||
    pitchLengthDe.test(terms)
  )
    return 'de';
}
const longerSummary =
  /^(?:(?:(?:(?:can|could) you )?(?:give|write) me )?(?:please )?(?:a )?(?:longer|more detailed) (?:summary|overview)(?: please)?|(?:(?:can|could) you )?make (?:the (?:summary|pitch)|it|that) (?:a bit |a little )?longer(?: please)?|(?:bitte )?(?:eine )?(?:laengere|ausfuehrlichere) (?:zusammenfassung|uebersicht)(?: bitte)?)$/;
const interestingHighlight =
  /^(?:(?:(?:tell|show|give) me |what (?:is|s) )?(?:one |an? |the )?(?:most )?(?:interesting|surprising|fun) (?:detail|fact|thing)(?: about (?:timo(?: rzipa)?|him|his work|the portfolio))?(?: please)?|(?:(?:nenn|zeig) mir )?(?:ein )?(?:interessantes|spannendes|ueberraschendes) (?:detail|beispiel)(?: (?:ueber|zu) timo)?(?: bitte)?)$/;
const careerInventorySubject =
  '(?:work(?: experience)?|(?:professional )?experience|career(?: history)?|jobs?|roles?)';
const workAndProjectInventory = new RegExp(
  '^(?:(?:please )?(?:list|show(?: me)?|give me|what are) (?:all (?:of )?)?(?:(?:timo ?s|his|your|the) )?' +
    '(?:' +
    careerInventorySubject +
    ' and (?:personal )?projects|(?:personal )?projects and ' +
    careerInventorySubject +
    ')' +
    '(?: (?:of|by|from) timo)?(?: please)?|(?:liste|zeig(?: mir)?) (?:alle? )?(?:timos )?(?:arbeit|jobs?|stellen|berufserfahrung) und projekte[n]?(?: von timo)?(?: auf)?)$',
);
const inventorySummaryEn =
  /^(?:(?:can|could|would) you )?(?:please )?(?:summari[sz]e|sum up|(?:(?:give|show|write) me )?(?:an? )?(?:(?:nice|short|quick|brief|concise) )?(?:summary|(?<overview>overview)) (?:of|about)) /;
const inventorySummaryDe =
  /^(?:(?:gib|zeig|schreib) mir )?(?:bitte )?(?:eine )?(?:(?:kurze|knappe|schoene|ausfuehrliche) )?(?:zusammenfassung|uebersicht) (?:(?:von|ueber) )?/;
const germanSummarize =
  /^(?:bitte )?fass(?:e)? (?:mir )?(?:bitte )?(.+) zusammen(?: bitte)?$/;
const summaryStyleTail =
  /(?: (?:nicely|briefly|concisely|in (?:a few words|simple terms)|please|bitte|kurz|knapp))+$/;
const MAX_SUMMARY_TYPOS = 2;
const summaryWords = [
  'summarize',
  'summary',
  'overview',
  'longer',
  'detailed',
  'work',
  'experience',
  'career',
  'projects',
  'zusammenfassung',
  'uebersicht',
  'zusammen',
  'laenger',
  'laengere',
  'ausfuehrlichere',
  'ausfuehrlicher',
  'projekte',
  'projekten',
  'lebenslauf',
  'berufserfahrung',
];
const literalSummaryWords = new Set([
  ...summaryWords,
  'summarise',
  'project',
  'projekt',
  'works',
  'word',
]);

function repairSummarySpelling(terms: string) {
  let fixes = 0;
  const repaired = terms.split(' ').map((word) => {
    if (literalSummaryWords.has(word)) return word;
    const matches = summaryWords.filter(
      (expected) =>
        isSingleTypo(word, expected) ||
        (expected === 'summarize' && isSingleTypo(word, 'summarise')),
    );
    if (matches.length !== 1) return word;
    fixes++;
    return matches[0];
  });
  return fixes > 0 && fixes <= MAX_SUMMARY_TYPOS ? repaired.join(' ') : terms;
}

function isSummaryExpansion(terms: string) {
  if (longerSummary.test(terms) || shortExpansion.test(terms)) return true;
  const repaired = repairSummarySpelling(terms);
  return longerSummary.test(repaired) || shortExpansion.test(repaired);
}

export function repairReviewedSummaryText(terms: string) {
  const repaired = repairSummarySpelling(terms);
  return repaired !== terms &&
    (exactSummaryOverviewIds(repaired) ||
      longerSummary.test(repaired) ||
      shortExpansion.test(repaired))
    ? repaired
    : terms;
}
const WORK_AND_PROJECT_IDS = [
  'career-role-titles',
  'portfolio-project-inventory',
] as const;
const broadPortfolioSubject =
  /^(?:(?:all|everything|what) (?:that )?(?:timo|he|you) (?:does|do|(?:is|are) (?:currently )?doing)|(?:was )?timo (?:alles )?(?:gerade )?macht)$/;
const projectInventory =
  /^(?:(?:list|show(?: me)?) all (?:of )?(?:(?:timo ?s|his|your|the) )?projects(?: please)?|(?:liste|zeig(?: mir)?) alle (?:timos )?projekte(?: von timo)?(?: auf)?)$/;
const workTopic = /^(?:work(?: experience)?|career|arbeit|berufserfahrung)$/;
const stadlerOverview =
  /^(?:(?:tell me about|what did (?:timo|he|you) do at|was hat (?:timo|er) bei) )?stadler(?: (rds|altenrhein))?(?: gemacht)?$/;
export const workDetails =
  /^(?:(?:(?:tell|give|show) me )?(?:more (?:details? )?about|expand on) (?:(?:his|timo ?s|your|the) )?(?:work(?: experience)?|career)|(?:erzaehl mir )?mehr (?:zu|ueber) (?:(?:timos|seine|seiner|die|der) )?(?:arbeit|berufserfahrung))$/;
const profileHighlightsQuestion = 'portfolio highlights';
const highlightIds = [
  'hearthcoil-launcher-playtest',
  'spotify-reconciliation-example',
  'portfolio-website-architecture',
  'htl-dornbirn-class-website',
  'homelab-motivation',
];

export function profileHighlightIds(
  terms: string,
  history: readonly ChatTurn[],
) {
  if (terms !== profileHighlightsQuestion && !interestingHighlight.test(terms))
    return;
  const seen = shownFactIds(history);
  return highlightIds.filter((id) => !seen.has(id));
}

/**
 * The next unseen reviewed facts when “more” follows a broad topic answer,
 * such as “any more reasons?” after “why hire Timo?”. Empty once the topic is
 * exhausted; undefined when the question does not continue a topic.
 */
export function topicMoreIds(terms: string, history: readonly ChatTurn[]) {
  if (!moreQuestion.test(terms)) return;
  const anchor = history.findLast(({ question }) => {
    const prior = normalize(question);
    return !moreQuestion.test(prior) && !acknowledgement.test(prior);
  });
  if (!anchor) return;
  const topic = answerTopic(anchor.claimIds ?? []);
  const fromAnswer = topic && continuationOf(topic);
  const pools =
    topicContinuations(normalize(removeChatPrefix(anchor.question))) ??
    (fromAnswer ? [fromAnswer] : undefined);
  if (!pools) return;
  const shown = shownFactIds(history);
  const unseen = (id: string) => !shown.has(id);
  return interleaveFacts(pools.map((pool) => pool.filter(unseen))).ids;
}

export function profileFollowUp(terms: string, history: readonly ChatTurn[]) {
  const previous = normalize(history.at(-1)?.question ?? '');
  if (isSummaryExpansion(terms)) {
    const anchor = normalize(
      history.findLast(({ question }) => {
        const prior = normalize(question);
        return (
          !isSummaryExpansion(prior) &&
          !pitchLengthCorrection.test(prior) &&
          !moreQuestion.test(prior) &&
          !acknowledgement.test(prior)
        );
      })?.question ?? '',
    );
    const overview = summaryOverviewIds(anchor);
    if (overview === CV_OVERVIEW_IDS) return 'longer summary of his cv';
    if (overview === WORK_EXPERIENCE_IDS || workTopic.test(anchor))
      return 'longer summary of his work experience';
    if (
      overview === PROJECT_OVERVIEW_IDS ||
      /^(?:projects|projekte)$/.test(anchor) ||
      projectInventory.test(anchor)
    )
      return 'longer summary of his projects';
    if (
      overview === EXTENDED_PITCH_IDS ||
      overview?.includes('portfolio-pitch') ||
      workAndProjectInventory.test(anchor)
    )
      return 'longer summary of timo';
    if (anchor && Object.hasOwn(expandedSummaries, anchor)) return anchor;
    const topicSummary = topicLongerSummary(anchor);
    if (topicSummary) return topicSummary;
    if (shortExpansion.test(repairSummarySpelling(terms)))
      terms = anchor ? 'tell me more' : 'longer summary please';
  }
  if (pitchLengthCorrection.test(terms)) {
    const previousPitch = normalize(
      history.findLast(
        ({ question }) => !pitchLengthCorrection.test(normalize(question)),
      )?.question ?? '',
    );
    if (wordCountSummary(previousPitch)) return previousPitch;
    if (extendedPitch.test(previousPitch) || profilePitch.test(previousPitch))
      return '200 word pitch about timo';
  }
  if (moreQuestion.test(terms)) {
    if (educationOverview.test(previous)) return 'education projects';
    const anchor = normalize(
      history.findLast(
        ({ question }) => !moreQuestion.test(normalize(question)),
      )?.question ?? '',
    );
    if (profilePitch.test(anchor) || interestingHighlight.test(anchor))
      return profileHighlightsQuestion;
  }
  if (
    /^(?:motivation|why|warum)$/.test(terms) &&
    /^(?:home ?lab|tell me about (?:the |his )?home ?lab|erzaehl mir (?:vom|ueber das) home ?lab)$/.test(
      previous,
    )
  )
    return 'homelab motivation';
  if (perks.test(terms) && hiring.test(previous)) return previous;
  if (
    petKinds.test(terms) &&
    reviewedPets(previous)?.ids.includes('about.cats')
  )
    return 'what kind of cats';
  return terms;
}

export function profileQuestionNote(
  terms: string,
  locale: Locale,
  question = terms,
) {
  if (isSummaryExpansion(terms))
    return locale === 'de'
      ? 'Möchtest du eine längere Zusammenfassung von Timos Lebenslauf, seiner Berufserfahrung oder seinen Projekten?'
      : 'Would you like a longer summary of Timo’s CV, work experience, or projects?';
  if (personalJudgment.test(terms))
    return locale === 'de'
      ? 'Das öffentliche Portfolio beschreibt Timos Arbeit und Projekte. Möchtest du nach einer konkreten Projektgrenze oder einem Zeitraum im Lebenslauf fragen?'
      : 'The public portfolio describes Timo’s work and projects. Would you like to ask about a specific project limitation or a period in his CV?';
  if (cvGaps.test(terms) && !approvedAnswer(terms, question))
    return locale === 'de'
      ? 'Welchen Zeitraum im Lebenslauf möchtest du prüfen?'
      : 'Which period in his CV would you like to check?';
  if (terms === 'motivation')
    return locale === 'de'
      ? 'Meinst du seine Motivation für das Homelab oder für seine Projekte?'
      : 'Do you mean his motivation for self-hosting or for his projects?';
}

export interface AnswerChoice {
  /** Stable across languages; buttons answer by id. */
  id: string;
  /** The label shown in the current language. */
  label: string;
  /** Every language's name, so a typed pick resolves after a switch. */
  names: readonly string[];
  ids: readonly string[];
}

const choiceNames = {
  cv: { en: 'CV', de: 'Lebenslauf' },
  work: { en: 'Work experience', de: 'Berufserfahrung' },
  projects: { en: 'Projects', de: 'Projekte' },
  homelab: { en: 'Homelab', de: 'Homelab' },
} as const satisfies Record<string, Record<Locale, string>>;

function choice(
  id: keyof typeof choiceNames,
  locale: Locale,
  ids: readonly string[],
): AnswerChoice {
  const names = choiceNames[id];
  return {
    id,
    label: names[locale],
    names: [...new Set(Object.values(names))],
    ids,
  };
}

/** Answer options for a clarification note, answered locally when picked. */
export function profileQuestionChoices(
  terms: string,
  locale: Locale,
): readonly AnswerChoice[] | undefined {
  if (isSummaryExpansion(terms))
    return [
      choice('cv', locale, expandedSummaries['longer summary of his cv']),
      choice(
        'work',
        locale,
        expandedSummaries['longer summary of his work experience'],
      ),
      choice(
        'projects',
        locale,
        expandedSummaries['longer summary of his projects'],
      ),
    ];
  if (terms === 'motivation')
    return [
      choice('homelab', locale, ['homelab-motivation']),
      choice('projects', locale, ['portfolio-leisure']),
    ];
}

export function modelOverviewIds(terms: string): readonly string[] | undefined {
  if (asksPetDetails(terms)) return PET_DETAIL_IDS;
  if (jobTitles.test(terms)) return ['career-role-titles'];
  if (
    workTopic.test(terms) ||
    englishWorkSummary.test(terms) ||
    germanWorkSummary.test(terms)
  )
    return WORK_EXPERIENCE_IDS;
}

export function summaryOverviewIds(
  terms: string,
): readonly string[] | undefined {
  const exact = exactSummaryOverviewIds(terms);
  if (exact) return exact;
  const repaired = repairSummarySpelling(terms);
  if (repaired !== terms) return exactSummaryOverviewIds(repaired);
}

function exactSummaryOverviewIds(terms: string): readonly string[] | undefined {
  if (Object.hasOwn(expandedSummaries, terms))
    return expandedSummaries[terms as keyof typeof expandedSummaries];
  if (extendedPitch.test(terms)) return EXTENDED_PITCH_IDS;
  const wordCount = wordCountSummary(terms);
  if (wordCount) return wordCount.ids;
  if (profilePitch.test(terms)) return ['portfolio-pitch'];
  if (openSourceDescription.test(terms)) return OPEN_SOURCE_IDS;
  if (englishWorkSummary.test(terms) || germanWorkSummary.test(terms))
    return WORK_EXPERIENCE_IDS;
  const english = inventorySummaryEn.exec(terms);
  const request =
    germanSummarize.exec(terms)?.[1] ??
    (english
      ? terms.slice(english[0].length)
      : terms
          .replace(inventorySummaryDe, '')
          .replace(/^fass(?:e)? (?:mir )?(?:bitte )?zusammen /, ''));
  if (request === terms) return;
  const subject = request.replace(summaryStyleTail, '');
  if (
    /^(?:(?:his |your |timo s |the )?(?:cv|resume|curriculum vitae)|(?:timos |sein(?:es|en)? |der )?lebenslauf(?:s)?)$/.test(
      subject,
    )
  )
    return CV_OVERVIEW_IDS;
  if (englishWorkSummary.test('summary of ' + subject))
    return WORK_EXPERIENCE_IDS;
  if (
    broadPortfolioSubject.test(subject) &&
    /\b(?:doing|gerade)\b/.test(subject)
  )
    return ['current-work'];
  if (english?.groups?.overview && /^what (?:he|you) do(?:es)?$/.test(subject))
    return WORK_EXPERIENCE_IDS;
  if (
    workAndProjectInventory.test('list ' + subject) ||
    workAndProjectInventory.test('liste ' + subject) ||
    broadPortfolioSubject.test(subject)
  ) {
    return [...WORK_AND_PROJECT_IDS, 'portfolio-pitch'];
  }
  if (
    /^(?:(?:all )?(?:his |timo s |your |the )?projects|(?:alle[rn]? )?(?:timos |seine[rn]? |die |der )?projekte[n]?)$/.test(
      subject,
    )
  )
    return PROJECT_OVERVIEW_IDS;
}

function reviewedPets(terms: string): ReviewedAnswer | undefined {
  const name = catName.exec(terms)?.[0];
  if ((!name && !petTopic.test(terms)) || unsupportedPetDetail.test(terms))
    return;
  if (petSex.test(terms)) return { ids: ['about.cats.sex'] };
  if (
    name &&
    (petDetails.test(terms) ||
      /^(?:rudi|georgi|benji|(?:tell me about|who is|wer ist|erzaehl mir von) (?:rudi|georgi|benji))$/.test(
        terms,
      ))
  ) {
    return exactBreed.test(terms)
      ? { ids: ['about.cats.' + name], partial: true }
      : { ids: ['about.cats.' + name] };
  }
  if ((petDetails.test(terms) || petKinds.test(terms)) && petTopic.test(terms))
    return {
      ids: PET_DETAIL_IDS,
    };
  if (petNames.test(terms) && petTopic.test(terms))
    return { ids: ['about.cats.names'] };
  if (
    /^(?:pets?|cats?|haustiere?|katzen?|(?:does (?:timo|he) have|do you have|hat (?:timo|er)|hast du) (?:any )?(?:pets?|cats?|haustiere?|katzen?)|(?:what pets does (?:timo|he) have|welche haustiere hat (?:timo|er))|(?:how many (?:cats|pets) does (?:timo|he) have|wie viele (?:katzen|haustiere) hat (?:timo|er))|(?:tell me about|erzaehl mir von) (?:timo s|his|seinen|timos) (?:pets?|cats?|haustiere?n?|katzen))$/.test(
      terms,
    )
  )
    return { ids: ['about.cats'] };
}

const currentActivityQuestion =
  /^(?:what (?:is (?:timo(?: rzipa)?|he)|are you) (?:currently doing|doing (?:now|right now|at the moment|these days))|(?:what (?:is|s)|whats) (?:timo(?: rzipa)?|he) up to(?: (?:now|right now|at the moment|these days|lately))?|was (?:macht (?:timo(?: rzipa)?|er)|machst du) (?:gerade|aktuell|zurzeit|im moment))$/;
const openSourceOverview =
  /^(?:open ?source(?: (?:work|projects|contributions|arbeit|projekte|beitraege))?|show me (?:timo s |his |your )?open ?source(?: (?:work|projects|contributions))?|(?:what|which) open ?source projects (?:has (?:timo|he) contributed to|has (?:timo|he) worked on|have you contributed to)|(?:welche (?:open ?source|quelloffenen) projekte hat timo (?:unterstuetzt|entwickelt)|wo hat timo zu open ?source beigetragen))$/;
const openSourceDescription =
  /^(?:(?:(?:can|could|would) you )?(?:please )?tell me (?:something )?about (?:timo s |his |your )?open ?source(?: (?:work|projects|contributions))?|(?:kannst du mir (?:bitte )?(?:(?:et)?was )?(?:ueber|zu) open ?source(?: (?:arbeit|projekte|beitraege))? (?:sagen|erzaehlen)|erzaehl(?:e)? mir (?:bitte )?(?:(?:et)?was )?(?:ueber|zu) open ?source(?: (?:arbeit|projekte|beitraege))?))$/;
const OPEN_SOURCE_IDS = ['myspeed-fork', 'spotify-upstream-review'] as const;

export function needsDatedWorkEvidence(terms: string) {
  return (
    currentActivityQuestion.test(terms) ||
    /^(?:what(?: projects)? (?:are you|is (?:timo|he)) (?:currently )?working on(?: (?:now|right now|at the moment|these days))?|what (?:have you|has (?:timo|he)) been working on (?:lately|recently|these days)|(?:woran|was) (?:arbeitet (?:timo|er)|arbeitest du) (?:gerade|aktuell|zurzeit|im moment)|welche projekte (?:baut (?:timo|er)|baust du) (?:gerade|aktuell|jetzt))$/.test(
      terms,
    )
  );
}

export function approvedAnswer(
  terms: string,
  question = terms,
  includeModelEvidence = false,
): ReviewedAnswer | undefined {
  const jointlyReviewed = reviewedSpotifyRewriteAndStack(terms);
  if (jointlyReviewed) return jointlyReviewed;
  const clauses = questionClauses(question);
  if (clauses.length <= 1) {
    const answer = approvedClause(terms);
    // A reviewed partial answer already says what is missing.
    return answer && !labelsGap(answer) && lacksRequest(terms, answer)
      ? undefined
      : answer;
  }
  const parts = reviewedCompoundClauses(clauses, terms);
  const answer = combineReviewedClauses(
    parts.map((part) =>
      includeModelEvidence && needsCompoundSelection(part)
        ? { ids: part.modelIds.slice(0, 1) }
        : part.reviewed,
    ),
  );
  return answer && includeModelEvidence && parts.some(needsCompoundSelection)
    ? { ...answer, preferModel: true }
    : answer;
}

/**
 * Combines clause answers within the claim limit. A precise clause keeps all
 * of its evidence or is marked missing; each broad topic clause first gets one
 * representative fact, and spare slots then go to broad clauses in turn.
 */
export function combineReviewedClauses(
  clauses: readonly ReviewedAnswer[],
): ReviewedAnswer | undefined {
  const picked = clauses.map((): string[] => []);
  const used = new Set<string>();
  const isBroad = (clause: ReviewedAnswer) =>
    Boolean(clause.broad && clause.ids.length);
  const broadAfter = (index: number) =>
    clauses.slice(index + 1).filter(isBroad).length;
  const take = (index: number, id: string) => {
    picked[index].push(id);
    used.add(id);
  };
  clauses.forEach((clause, index) => {
    if (isBroad(clause)) {
      const id = clause.ids.find((entry) => !used.has(entry)) ?? clause.ids[0];
      if (used.has(id) || used.size < MAX_CLAIMS) take(index, id);
      return;
    }
    const fresh = clause.ids.filter((id) => !used.has(id));
    if (
      clause.ids.length &&
      used.size + fresh.length <= MAX_CLAIMS - broadAfter(index)
    )
      for (const id of clause.ids) take(index, id);
  });
  for (let depth = 1; used.size < MAX_CLAIMS; depth++) {
    const next = clauses.flatMap((clause, index) =>
      isBroad(clause) && depth < clause.ids.length
        ? [{ index, id: clause.ids[depth] }]
        : [],
    );
    if (!next.length) break;
    for (const { index, id } of next)
      if (!used.has(id) && used.size < MAX_CLAIMS) take(index, id);
  }
  let missing: MissingDetail | undefined;
  clauses.forEach((clause, index) => {
    if (clause.missing === 'cv-gaps') missing = clause.missing;
    else if (!picked[index].length || clause.partial)
      missing ??= clause.missing ?? 'additional-question';
  });
  const ids = [...new Set(picked.flat())];
  if (ids.length) return missing ? { ids, partial: true, missing } : { ids };
}

export type ReviewedCompoundClause = {
  question: string;
  reviewed: ReviewedAnswer;
  modelIds: readonly string[];
};

export function needsCompoundSelection({
  reviewed,
  modelIds,
}: ReviewedCompoundClause) {
  return !reviewed.ids.length && !reviewed.missing && modelIds.length > 0;
}

/** The catalogue topics a normalized clause names, each counted once. */
function namedTopics(terms: string) {
  const haystack = ' ' + terms + ' ';
  return [
    ...new Set(
      Object.values(sources)
        .flatMap(({ topics }) => topics)
        .map(normalize)
        .filter((topic) => haystack.includes(' ' + topic + ' ')),
    ),
  ];
}

/** A reference back to an earlier subject ("for it", "dafür"). */
const backReference =
  /\b(?:it|that|them|dafuer|dazu|damit|daran|darauf|davon)\b|\b(?:for|about|on|of|with|to|fix|solve|resolve|address|handle|debug|test|verify) this\b|\bthis$|\b(?:hat|hast|hatte|hatten|wurde|wurden|wird) (?:er|sie|du|man|timo) (?:das|dies|dieses|es)\b|\b(?:das|dies|dieses) (?:\w+ )?(?:loesen|geloest|beheben|behoben|testen|getestet|pruefen|geprueft)\b/;

/**
 * The scope each clause is judged in. A clause naming a subject is about that
 * subject alone; "it" or "dafür" refers to the immediately preceding clause's
 * subject, and an ambiguous one (two subjects) refers to none. Any other
 * clause shares the whole message's scope ("When and where did …?").
 */
export function clauseSubjectScopes(
  clauses: readonly string[],
  scope: string,
): string[] {
  const subjects: string[][] = [];
  const scopes: string[] = [];
  const terms = clauses.map((clause) => withCanonicalNames(normalize(clause)));
  terms.forEach((clause, index) => {
    // A pronoun with no subject ID of its own refers back even when the clause
    // names a detail topic ("automated tests for it").
    const referring =
      backReference.test(clause) &&
      !canonicalSubjects(clause).length &&
      subjects[index - 1]?.length;
    const ids = canonicalSubjects(clause);
    const named = referring ? [] : ids.length ? ids : namedTopics(clause);
    if (named.length) {
      subjects.push(named);
      return scopes.push(clause);
    }
    const previous = subjects[index - 1];
    if (backReference.test(clause) && previous?.length) {
      subjects.push(previous);
      return scopes.push(
        previous.length === 1 ? clause + ' ' + scopes[index - 1] : clause,
      );
    }
    subjects.push([]);
    scopes.push(scope);
  });
  return scopes;
}

/** A project page's sources all belong to one project subject. */
const PROJECT_PAGE = /^\/projects\/./;

/**
 * The subjects a normalized text names, with the topic phrases that name
 * them. Sources of one project page, and sources sharing a phrase, are one
 * subject ("SpotifyTracker" names the project and its pull requests).
 */
function namedSources(terms: string) {
  const haystack = ' ' + terms + ' ';
  const pages = new Map<string, Set<string>>();
  for (const [id, { topics }] of Object.entries(sources)) {
    const page = sourcePage(id as keyof typeof sources);
    const key = PROJECT_PAGE.test(page) ? page : id;
    for (const topic of topics.map(normalize))
      if (haystack.includes(' ' + topic + ' '))
        pages.set(key, (pages.get(key) ?? new Set()).add(topic));
  }
  const subjects: Set<string>[] = [];
  for (const phrases of pages.values()) {
    const same = subjects.filter((subject) =>
      [...phrases].some((phrase) => subject.has(phrase)),
    );
    const merged = new Set([...phrases, ...same.flatMap((set) => [...set])]);
    subjects.splice(
      0,
      subjects.length,
      ...subjects.filter((set) => !same.includes(set)),
      merged,
    );
  }
  return subjects.map((phrases) => ({
    phrases: [...phrases].sort((a, b) => b.length - a.length),
  }));
}

/** A word that joins subjects ("Tutto and Hearthcoil"), dropped with a subject. */
const CONJUNCTION = '(?:and|und|or|oder|vs|versus)';

/** The clause without the topic phrases of the sources other than `own`. */
function withoutOtherSubjects(
  clause: string,
  own: readonly string[],
  others: readonly string[],
) {
  let rest = ` ${clause} `;
  for (const phrase of others)
    if (!own.some((name) => name.includes(phrase)))
      rest = rest.replace(
        new RegExp(`(?: ${CONJUNCTION})? ${phrase}(?: ${CONJUNCTION})? `, 'g'),
        ' ',
      );
  return rest.trim().replaceAll(/\s+/g, ' ');
}

/**
 * The queries that retrieve a question's facts, one per subject: a clause
 * naming two sources becomes one query per source, a clause naming none
 * borrows the subject of the clause before it ("for it") or, failing that,
 * the single source the earlier turns were about (`earlier`, normalized). A
 * named subject always wins, and an ambiguous earlier subject carries
 * nothing. Empty when the question is one clause that keeps its own query.
 */
export function retrievalQueries(
  clauses: readonly string[],
  earlier = '',
): string[] {
  const scopes = clauseSubjectScopes(clauses, '');
  const carried = namedSources(earlier);
  const carry = carried.length === 1 ? carried[0].phrases[0] : '';
  const queries = clauses.flatMap((clause, index) => {
    const terms = normalize(clause);
    const named = namedSources(terms);
    if (named.length > 1)
      return named.map(({ phrases }) =>
        withoutOtherSubjects(
          terms,
          phrases,
          named.flatMap((source) => source.phrases),
        ),
      );
    if (named.length) return [clause];
    if (backReference.test(terms) && scopes[index] !== '')
      return [scopes[index]];
    return [carry ? clause + ' ' + carry : clause];
  });
  const unchanged =
    clauses.length === 1 && queries.length === 1 && queries[0] === clauses[0];
  return unchanged ? [] : [...new Set(queries)];
}

export function reviewedCompoundClauses(
  clauses: readonly string[],
  scope: string,
): ReviewedCompoundClause[] {
  const scopes = clauseSubjectScopes(clauses, scope);
  const reviewed = clauses.slice(0, MAX_CLAIMS).map((question, index) => {
    const terms = normalize(question);
    const direct =
      reviewedFactId(terms) ??
      (abacusRoleQuestion.test(terms) ? 'abacus-workflow' : undefined);
    const answer = approvedClause(terms) ?? { ids: direct ? [direct] : [] };
    const modelIds = reviewedCompoundFactIds(terms, scopes[index]);
    const evidence = answer.ids.length ? answer.ids : modelIds;
    // A clause asking for a detail its evidence never states stays missing.
    if (evidence.length && lacksRequest(terms, { ...answer, ids: evidence }))
      return {
        question,
        reviewed: { ids: [], missing: 'additional-question' as const },
        modelIds: [],
      };
    const reviewed: ReviewedAnswer = cvGaps.test(terms)
      ? { ...answer, partial: true, missing: 'cv-gaps' }
      : answer;
    return { question, reviewed, modelIds };
  });
  if (clauses.length > MAX_CLAIMS)
    reviewed.push({ question: '', reviewed: { ids: [] }, modelIds: [] });
  return reviewed;
}

/**
 * How well Timo speaks German or English ("Does Timo speak German?", "Wie gut
 * ist Timos Englisch?"): a content question the reviewed language facts
 * answer, never a request for a file.
 */
const languageProficiency = new RegExp(
  '^(?:' +
    [
      '(?:does|do|can) (?:timo|he|you) speak (?:german|english)(?: (?:fluently|well|natively))?',
      'how (?:well|good|fluent) (?:does (?:timo|he)|do you) speak (?:german|english)',
      'how (?:good|fluent|well) is (?:timo s|his|your) (?:german|english)',
      'is (?:timo s|his|your) (?:german|english) (?:fluent|native|good|strong)',
      'is (?:german|english) (?:timo s|his|your) (?:native|first|mother) (?:language|tongue)',
      'spricht (?:timo|er) (?:fliessend )?(?:deutsch|englisch)(?: (?:fliessend|gut|auf muttersprachlichem niveau))?',
      'sprichst du (?:fliessend )?(?:deutsch|englisch)',
      'wie gut (?:spricht (?:timo|er)|ist (?:timos|sein)) (?:deutsch|englisch)',
      'ist (?:deutsch|englisch) (?:timos|seine) (?:muttersprache|erstsprache)',
      'ist (?:timos|sein) (?:deutsch|englisch) (?:fliessend|gut|muttersprachlich)',
    ].join('|') +
    ')$',
);

export const abacusRoleQuestion =
  /^(?:(?:what (?:does timo|do you) (?:do|work on)|what does he do) (?:at abacus|in the erp)|was macht (?:timo|er) (?:bei abacus|im erp)|was machst du bei abacus|woran arbeitet timo bei abacus)$/;

// These are positive coverage rules, separate from likelihood scores used to
// retrieve candidates for standalone model questions.
const compoundCoverage = [
  {
    ids: ['spotify-python'],
    question:
      /^(?:(?:which|what) project (?:used|uses) (?:python and )?flask|(?:where|what project) did timo use (?:python and )?flask|welch\w* projekt (?:nutzt|nutzte|verwendet|verwendete) (?:python und )?flask|wofuer hat timo (?:python und )?flask eingesetzt)$/,
  },
  {
    ids: ['carini-team'],
    scope: carini,
    question:
      /^(?:was carini (?:an? )?team (?:diploma )?project|what technical work did (?:timo|he) do|war carini (?:eine? )?(?:teamarbeit|teamprojekt)|was hat (?:timo|er) technisch umgesetzt)$/,
  },
  {
    ids: ['spotify-rewrite'],
    scope: spotifyTracker,
    question:
      /^(?:was spotify ?tracker (?:originally )?a fork|war spotify ?tracker (?:urspruenglich )?ein fork|what was rebuilt|was wurde neu entwickelt)$/,
  },
  {
    ids: ['spotify-recovery'],
    scope: spotifyTracker,
    question:
      /^(?:how does spotify ?tracker (?:recover|backfill) missed (?:plays|playbacks)|wie traegt spotify ?tracker verpasste wiedergaben nach|which live connection (?:can|does) it use(?: for that)?|welche live verbindung kann es (?:dafuer )?nutzen)$/,
  },
  {
    ids: ['abacus-workflow', 'abacus-recognition'],
    scope: /\babacus\b/,
    question:
      /^(?:what work does timo do downstream (?:in|at) abacus|(?:which|what) (?:(?:abacus|erp|document|beleg) )*workflow does timo (?:handle|manage|own)|welchen (?:(?:abacus|erp|beleg) )*workflow betreut timo(?: bei abacus)?)$/,
  },
  {
    // One reviewed fact covers both what the app builder blocked and how
    // Timo got push notifications enabled.
    ids: ['coilwatch-push-notifications'],
    scope: /\bcoilwatch\b/,
    question:
      /^(?:what did the (?:coilwatch )?(?:app )?(?:builder|tool)(?: for coilwatch)? (?:block|refuse|prevent)|what was blocked|how did (?:timo|he) (?:fix|solve|resolve|get around) (?:it|that|this)|was hat der (?:app )?(?:baukasten|builder)(?: von coilwatch)? blockiert|was wurde blockiert|wie hat (?:timo|er) (?:das|es) (?:geloest|behoben|umgangen))$/,
  },
  {
    ids: ['abacus-tests'],
    scope: /\babacus\b/,
    question:
      /^(?:did (?:timo|he) write automated tests for (?:it|that|this)|hat (?:timo|er) (?:dafuer|dazu) automatisierte tests geschrieben|hat (?:timo|er) (?:das|dies|es) mit automatisierten tests (?:abgesichert|getestet))$/,
  },
  {
    ids: ['abacus-recognition'],
    scope: /\babacus\b/,
    question:
      /^(?:who developed the (?:ocr )?recognition(?: upstream)?|does the evidence name the person who built recognition|wer entwickelte die (?:vorgelagerte )?(?:ocr )?erkennung)$/,
  },
];

export function reviewedCompoundFactIds(
  clause: string,
  scope: string,
): readonly string[] {
  return (
    compoundCoverage.find(
      ({ question, scope: topic }) =>
        (!topic || topic.test(scope)) && question.test(clause),
    )?.ids ?? []
  );
}

function reviewedSpotifyRewriteAndStack(
  terms: string,
): ReviewedAnswer | undefined {
  const [work, stack, extra] = terms.split(/\s+(?:and|und)\s+/);
  if (
    stack &&
    extra === undefined &&
    spotifyTracker.test(work) &&
    /^(?:what|which|was|welche)\b/.test(work) &&
    /\b(?:rebuild|rewrite|reimplement|neu entwickelt|neu geschrieben|umgebaut)\b/.test(
      work,
    ) &&
    /^(?:(?:what|which) (?:technology|technologies|tech stack|programming language) did (?:timo|he) use|welche (?:technologien?|programmiersprachen?) hat (?:timo|er) (?:genutzt|verwendet|eingesetzt))$/.test(
      stack,
    )
  )
    return { ids: ['spotify-python'] };
}

/** The reviewed stack fact for "which language does <project> use?", if recorded. */
function languageFact(terms: string): ReviewedAnswer | undefined {
  // Several forms may match one question with different project spans
  // ("the spotifytracker backend" vs "spotifytracker"); the first span that
  // names a project with a recorded stack decides.
  for (const form of languageQuestions) {
    const project = form.exec(terms)?.groups?.project;
    const known =
      project &&
      STACK_FACTS.find(({ name }) =>
        new RegExp(`^(?:${name.source})$`).test(project),
      );
    if (known) return { ids: [known.id] };
  }
  return undefined;
}

function approvedClause(terms: string): ReviewedAnswer | undefined {
  const summary = summaryOverviewIds(terms);
  if (summary) return { ids: summary };
  if (workAndProjectInventory.test(terms)) return { ids: WORK_AND_PROJECT_IDS };
  if (projectInventory.test(terms))
    return { ids: ['portfolio-project-inventory'] };
  const stadlerRole = stadlerOverview.exec(terms);
  if (stadlerRole)
    return {
      ids: [
        stadlerRole[1] === 'altenrhein' ? 'stadler-plugins' : 'stadler-vpn',
      ],
    };
  if (workDetails.test(terms)) return { ids: WORK_EXPERIENCE_IDS };
  if (educationOverview.test(terms)) return { ids: ['cv-degree', 'cv-matura'] };
  if (educationProjects.test(terms))
    return { ids: ['bachelor-contribution', 'htl-dornbirn-class-website'] };
  if (leisure.test(terms)) return { ids: ['portfolio-leisure'] };
  if (homelabMotivation.test(terms)) return { ids: ['homelab-motivation'] };
  if (hiring.test(terms))
    return { ids: ['abacus-workflow', 'stadler-vpn', 'spotify-python'] };
  if (publicTimeline.test(terms)) return { ids: ['cv-2015-2016'] };
  if (setbacks.test(terms))
    return cvGaps.test(terms)
      ? { ids: ['spotify-upstream-review'], partial: true, missing: 'cv-gaps' }
      : { ids: ['spotify-upstream-review'] };
  if (
    maintainerReview.test(terms) &&
    (spotifyTracker.test(terms) || /\bupstream spotify\b/.test(terms))
  )
    return { ids: ['spotify-upstream-review'] };

  if (needsDatedWorkEvidence(terms)) return { ids: ['current-work'] };
  const pets = reviewedPets(terms);
  if (pets) return pets;

  if (openSourceOverview.test(terms)) return { ids: OPEN_SOURCE_IDS };

  if (
    /^(?:where (?:is timo based|does timo live)|wo (?:ist timo ansaessig|wohnt timo|lebt timo))$/.test(
      terms,
    )
  )
    return { ids: ['portfolio-role-location'] };

  if (
    /^(?:(?:what|which) (?:spoken )?languages (?:does (?:timo|he) speak|do you speak)|what is timo s english level|what(?: s| is) (?:his|your) english level|welche sprachen (?:spricht (?:timo|er)|sprichst du)|welches (?:sprach|englisch)niveau hat timo(?: in englisch)?|wie gut spricht timo englisch)$/.test(
      terms,
    ) ||
    languageProficiency.test(terms) ||
    asksCvLanguages(terms)
  )
    return { ids: ['portfolio-spoken-languages'] };

  if (asksCvProjects(terms)) return { ids: ['cv-projects'] };

  const language = languageFact(terms);
  if (language) return language;

  if (
    spotifyTracker.test(terms) &&
    /\b(?:compare view|compare page|vergleichsansicht)\b/.test(terms) &&
    /\b(?:performance|benchmark|fast(?:er)?|speed|sort\w*|schnell\w*|umsortier\w*|latenz)\b/.test(
      terms,
    )
  )
    return keywordRoute('spotify-compare-performance');

  if (
    /\b(?:this (?:portfolio )?(?:website|site)|this portfolio|portfolio (?:website|stack)|diese (?:website|seite)|dieses portfolio)\b/.test(
      terms,
    ) &&
    /\b(?:stack|host\w*|built|same urls|gehostet|gebaut|sprachwahl|nginx|betrieben)\b/.test(
      terms,
    )
  )
    return keywordRoute('portfolio-website-architecture');

  if (
    tutto.test(terms) &&
    /\b(?:older server|archived server|aelteren? server|archivierten? server|321175e)\b/.test(
      terms,
    ) &&
    /\b(?:compatib\w*|kompatib\w*|commands|befehle|protokoll|protocol)\b/.test(
      terms,
    )
  )
    return keywordRoute(
      'tutto-online-compatibility',
      'compatible compatibility kompatibel kompatibilitaet'.split(' '),
    );

  // The play modes Tutto offers: one capability route for the browser index
  // and the gateway. Other relations (technology, protocol) stay unestablished.
  if (
    tutto.test(terms) &&
    /\b(?:online (?:mode|modus|modi|play|spiel\w*|rooms?|spielraeume\w*)|multiplayer|mehrspieler\w*|(?:online|mode|modus) (?:mode|modus))\b/.test(
      terms,
    )
  )
    return keywordRoute(
      'tutto-modes',
      'online mode modes modus modi rooms room spielraeume multiplayer mehrspieler lokal local play spiel spielen'.split(
        ' ',
      ),
    );

  if (
    /^(?:(?:does|can) ask otto (?:use|run on) (?:an? )?(?:llm|language model|ai)|is ask otto (?:an? )?(?:llm|language model|ai)|(?:nutzt|verwendet) ask otto (?:ein )?(?:llm|sprachmodell|ki)|ist ask otto (?:ein )?(?:llm|sprachmodell|ki))$/.test(
      terms,
    )
  )
    return { ids: ['tutto-coach'] };

  if (
    hearthcoil.test(terms) &&
    /^(?:which (?:company|publisher) published hearthcoil|who published hearthcoil|does hearthcoil have a publisher|how (?:will|does) (?:timo|he) (?:plan to )?(?:publish|release) hearthcoil|welch\w* (?:anbieter|firma|publisher) hat hearthcoil veroeffentlicht|wer hat hearthcoil veroeffentlicht|wie (?:will|moechte) (?:timo|er) hearthcoil veroeffentlichen)$/.test(
      terms,
    )
  )
    return { ids: ['hearthcoil-release-plan'] };

  if (
    /\bcoilwatch\b/.test(terms) &&
    /\bpush (?:notifications?|nachrichten|benachrichtigungen?)\b/.test(terms) &&
    /^(?:how|why|wie|warum)\b/.test(terms) &&
    /\b(?:working|enabled?|activate|blocked|blockiert|zum laufen|aktivier\w*|funktionier\w*)\b/.test(
      terms,
    )
  )
    return keywordRoute(
      'coilwatch-push-notifications',
      // The relations this route was reviewed for, as its matcher names them.
      'working enable enabled activate blocked blockiert laufen aktivieren aktiviert funktionieren'.split(
        ' ',
      ),
    );

  if (
    /\b(?:spotifystatstracker|spotify stats tracker|spotifytracker)\b/.test(
      terms,
    )
  ) {
    if (
      /\bimport\w*\b/.test(terms) &&
      /\b(?:upstream|original|urspruenglich\w*)\b/.test(terms) &&
      /\b(?:contribut\w*|improv\w*|verbesser\w*|beitrag)\b/.test(terms)
    )
      return keywordRoute('spotify-upstream-review');

    if (
      /^(?:who (?:created|started|originated|developed) (?:the )?(?:original |upstream )?|wer hat (?:das )?(?:urspruengliche )?)(?:spotifystatstracker|spotify stats tracker|spotifytracker)(?: entwickelt| erstellt)?$/.test(
        terms,
      )
    )
      return { ids: ['spotify-rewrite'] };

    if (
      /^what year did timo (?:invent|create|start) the original (?:spotifystatstracker|spotifytracker) upstream app$/.test(
        terms,
      )
    )
      return { ids: ['spotify-rewrite'], partial: true };
  }

  if (
    spotifyTracker.test(terms) &&
    lastFm.test(terms) &&
    genreCount.test(terms)
  )
    return { ids: ['spotify-enrichment'], partial: true };

  if (
    stadler.test(terms) &&
    /\b(?:exact (?:date|day)|genau\w* datum|genau\w* tag)\b/.test(terms) &&
    /\b(?:join\w*|start\w*|begann|angefangen|eintritt\w*)\b/.test(terms)
  )
    return keywordRoute('stadler-start-month');

  if (
    /\b(?:bachelor thesis|bachelorarbeit)\b/.test(terms) &&
    /\b(?:title|titel)\b/.test(terms) &&
    /^(?:what (?:is|was)|wie (?:lautete|lautet|hiess))\b/.test(terms)
  )
    return keywordRoute('bachelor-title');

  if (
    /\b(?:master(?: s)? degree|masterabschluss)\b/.test(terms) &&
    /\b(?:cv|lebenslauf)\b/.test(terms) &&
    /\b(?:lists?|mentions?|aufgefuehrt|steht|nennt)\b/.test(terms)
  )
    return keywordRoute(
      'cv-masters-listing',
      // Relations reviewed: which degrees the CV's education section lists.
      'list lists listed listing aufgefuehrt aufgelistet steht nennt degree abschluss master masterabschluss bachelor bsc after nach fh vorarlberg education ausbildung'.split(
        ' ',
      ),
    );

  if (carini.test(terms)) {
    if (
      monthlyBilling.test(terms) &&
      /\b(?:language|sprache|programmiersprache)\b/.test(terms)
    )
      return keywordRoute('carini-billing-scope', [
        'programming',
        'language',
        'sprache',
        'programmiersprache',
      ]);
    if (
      /\b(?:programming language|programmiersprache|technology|technologie)\b/.test(
        terms,
      ) &&
      /\b(?:document view(?:er)?|dokumentenansicht)\b/.test(terms)
    )
      return keywordRoute('carini-document-view', [
        'programming',
        'language',
        'programmiersprache',
        'technology',
        'technologie',
      ]);
  }

  if (
    myspeed.test(terms) &&
    forecast.test(terms) &&
    /^(?:can|does|kann|bietet|unterstuetzt)\b/.test(terms) &&
    /\b(?:bandwidth|bandbreit\w*|bill|rechnung)\b/.test(terms)
  )
    return keywordRoute(
      'myspeed-forecast-scope',
      // Relations reviewed: whether a forecast of bandwidth need or bill exists.
      'predict forecast vorhersagen prognose prognostizieren next naechste naechsten month monat year jahr bandwidth bandbreite bandbreitenbedarf bill rechnung kosten need needs bedarf'.split(
        ' ',
      ),
    );

  if (
    kniffel.test(terms) &&
    /\b(?:test|fixture|kniffel wahrscheinlichkeitstest)\b/.test(terms) &&
    /\b1 5\b/.test(terms) &&
    /\b(?:kept|behalten)\b/.test(terms)
  ) {
    if (
      /\b(?:classic|klassischen regeln)\b/.test(terms) &&
      /\b(?:last die just rolled a 6|letzte wuerfel zeigte gerade eine 6)\b/.test(
        terms,
      ) &&
      /\b(?:turn score was zero|zugpunktestand war null)\b/.test(terms) &&
      /\b(?:another draw is disabled|weitere karte kann nicht gezogen werden)\b/.test(
        terms,
      )
    )
      return { ids: ['tutto-kniffel-completed-fixture'] };
    if (
      /\b(?:probability test|wahrscheinlichkeitstest)\b/.test(terms) &&
      /\b(?:last die has not been rolled|letzte wuerfel wurde noch nicht geworfen)\b/.test(
        terms,
      )
    )
      return { ids: ['tutto-kniffel-completion-fixture'] };
  }

  // Summary requests for any subject and broad topic questions (“cv”,
  // “why hire?”, “Erfahrung”) come last, so every narrower reviewed route
  // above keeps priority.
  if (!modelOverviewIds(terms)) {
    const summary = summaryFactIds(terms);
    if (summary) return { ids: summary };
    const topic = topicSelection(terms);
    if (topic) return { ...topic, broad: true };
  }
}

export function asksUnsupportedDetail(terms: string) {
  return (
    (hasPetSubject(terms) && unsupportedPetDetail.test(terms)) ||
    (/\babacus\b/.test(terms) &&
      /\b(?:ocr|recognition|belegerkennung)\b/.test(terms) &&
      (/^(?:who|wer)\b/.test(terms) ||
        /\b(?:vendor|supplier|anbieter|lieferant)\b/.test(terms))) ||
    (kniffel.test(terms) &&
      /\b(?:odds|probability|recommend\w*|wahrscheinlichkeit|empfiehl\w*|punkte)\b/.test(
        terms,
      )) ||
    (hearthcoil.test(terms) &&
      /\b(?:release date|veroeffentlichungsdatum|wann (?:erscheint|wurde|wird) hearthcoil)\b/.test(
        terms,
      )) ||
    (myspeed.test(terms) &&
      /\b(?:how much|wie hoch|wie viel)\b/.test(terms) &&
      /\b(?:pay|bill|cost\w*|rechnung|kosten)\b/.test(terms)) ||
    (spotifyTracker.test(terms) &&
      lastFm.test(terms) &&
      genreCount.test(terms)) ||
    ((tutto.test(terms) || /\bask otto\b/.test(terms)) &&
      otto.test(terms) &&
      /\b(?:exact (?:odds|probabilit\w*)|genaue wahrscheinlichkeit)\b/.test(
        terms,
      )) ||
    (stadler.test(terms) &&
      /\b(?:outlook version|version of outlook)\b/.test(terms)) ||
    (myspeed.test(terms) &&
      /\b(?:bandwidth|bandbreit\w*)\b/.test(terms) &&
      forecast.test(terms)) ||
    (carini.test(terms) && monthlyBilling.test(terms))
  );
}
