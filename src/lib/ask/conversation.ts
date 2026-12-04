import type { Locale } from '../../i18n';
import { normalize } from './catalog';
import {
  casual,
  greeting,
  okay,
  removeChatPrefix,
  thanks,
  thanksAfterConfirmation,
} from './history';
import { PROJECTS_PATH } from './project-context';
import {
  modelOverviewIds,
  moreQuestion,
  pitchQuestionLocale,
  repairReviewedSummaryText,
} from './reviewed-questions';
import type { AnswerChoice } from './reviewed-questions';
import type { SiteSubject } from './site-content';

const copy = {
  en: {
    casual: 'Not much. What do you wanna know about Timo or his work?',
    greeting:
      'Hey! I can tell you about Timo’s projects, work, or homelab. What are you curious about?',
    thanks: 'You’re welcome!',
    okay: 'Okay. Ask me anything else about Timo.',
    help: 'Ask me what Timo built, what he does at Abacus, or how he runs his homelab. Follow-up questions are welcome.',
    which: 'Which project or machine do you mean?',
    clarify: (options: string) => 'Which one did you mean? ' + options + '?',
    unknown: [
      'I couldn’t find that in Timo’s portfolio. Pick a topic below or ask about one of his projects, his work, or his homelab.',
      'I’m not sure about that one. Try a topic below or name the project you’re interested in.',
    ],
  },
  de: {
    casual: 'Nicht viel. Was willst du über Timo oder seine Arbeit wissen?',
    greeting:
      'Hey! Ich erzähle dir gern von Timos Projekten, seiner Arbeit oder seinem Homelab. Was interessiert dich?',
    thanks: 'Gern!',
    okay: 'Alles klar. Frag mich gern etwas anderes über Timo.',
    help: 'Frag mich, was Timo gebaut hat, was er bei Abacus macht oder wie er sein Homelab betreibt. Du kannst auch nachfragen.',
    which: 'Welches Projekt oder welchen Rechner meinst du?',
    clarify: (options: string) => 'Was davon meinst du? ' + options + '?',
    unknown: [
      'Dazu finde ich in Timos Portfolio nichts. Wähle unten ein Thema oder frag nach seinen Projekten, seiner Arbeit oder seinem Homelab.',
      'Da bin ich mir nicht sicher. Probier ein Thema unten oder nenn das Projekt, das dich interessiert.',
    ],
  },
};

const help =
  /^(?:what can (?:you do|i ask(?: you)?|you help(?: me)? with)|what do you know|who are you|(?:can|could|would) you (?:please )?help(?: me)?(?: please)?|(?:i need )?help|was kannst du|was kann ich (?:dich )?fragen|wer bist du|(?:(?:wo(?:bei|mit)|wie) )?(?:kannst|koenntest) du (?:mir )?(?:bitte )?helfen|(?:ich brauche )?hilfe)$/;
export { moreQuestion, removeChatPrefix };
export const languageQuestion =
  /^(?:(?:programming )?lang(?:ua|au)ges?|(?:programmier)?sprachen?|(?:in )?(?:what|which) (?:programming )?lang(?:ua|au)ges?(?: (?:does (?:it )?)?use| (?:is|was) (?:it )?(?:written|built) in| was used for)?|(?:welche[nr]?|in welcher) (?:programmier)?sprachen?(?: (?:nutzt|verwendet|geschrieben|ist geschrieben)(?: es)?)?)$/;
const countQuestion =
  /^(?:how many (?:letters? )?["'“‘]?(\p{L})["'”’]?s? (?:are |are there )?in|wie viele (?:buchstaben )?["'„]?(\p{L})["'“]? (?:sind |gibt es )?in)(?: the word| dem wort| im wort)?\s+["'“‘„]?(\p{L}+)["'”’“]?[?.!]*$/iu;
/** German openings no English question starts with, checked before the "Was X …ed" English heuristic. */
const strongGermanOpening =
  /^(?:was (?:ist|sind|war|waren)|wer (?:ist|sind|war|waren)|wie hei(?:ss|ß)t|wie hiess)\b/u;
const ambiguousShortFragment = /^[\p{L}\p{N}_-]{1,4}$/u;

const LANGUAGE_WORD = String.raw`(english|englisch\w*|german|deutsch\w*)`;
const ASK_FOR_EN = String.raw`(?:(?:please|bitte) )?(?:(?:can|could|would|will) you (?:please )?)?`;
const ASK_FOR_DE = String.raw`(?:(?:bitte|ab jetzt|jetzt) )*(?:(?:kannst|koenntest|wuerdest|magst) du (?:bitte )?)?`;
const AFTER = String.raw`(?: (?:please|bitte|now|jetzt|from now on|ab jetzt|weiter))*`;
/** "Answer in German", "Antworte auf Englisch": a reply-language preference. */
const replySwitchEn = new RegExp(
  String.raw`^${ASK_FOR_EN}(?:answer|reply|respond|speak|write|talk|continue|switch|go)(?: back)?(?: to me)?(?: (?:now|from now on))?(?: (?:in|to))? ${LANGUAGE_WORD}${AFTER}$`,
);
const replySwitchDe = new RegExp(
  String.raw`^${ASK_FOR_DE}(?:antworte|antworten|schreib|schreibe|schreiben|sprich|sprechen|rede|wechsle|wechsel)(?: mir)?(?: bitte)?(?: ab jetzt| jetzt)? (?:auf|in|zu|zum) ${LANGUAGE_WORD}${AFTER}$`,
);
const replySwitchDeVerbLast = new RegExp(
  String.raw`^(?:(?:kannst|koenntest|wuerdest|magst) du )(?:bitte )?(?:ab jetzt )?(?:auf|in) ${LANGUAGE_WORD} (?:antworten|schreiben|sprechen)${AFTER}$`,
);
const replySwitchBare = new RegExp(
  String.raw`^(?:(?:ab jetzt|from now on) )?(?:in|auf) ${LANGUAGE_WORD}${AFTER}$`,
);
const targetLanguage = /^(?:english|englisch)/;

/**
 * The language a question only asks the replies to be in ("Answer in
 * German"), or null when it asks for anything else.
 */
export function replyLanguageSwitch(question: string): Locale | null {
  const text = normalize(question)
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const match =
    replySwitchEn.exec(text) ??
    replySwitchDe.exec(text) ??
    replySwitchDeVerbLast.exec(text) ??
    (AFTER_REQUIRED.test(text) ? replySwitchBare.exec(text) : null);
  if (!match) return null;
  return targetLanguage.test(match[1]) ? 'en' : 'de';
}
/** A bare "in German" only counts as a switch when it is asked politely. */
const AFTER_REQUIRED = /\b(?:please|bitte)$/;

export function questionLocale(question: string, fallback: Locale): Locale {
  const text = normalize(question);
  const pitchLocale = pitchQuestionLocale(text);
  if (pitchLocale) return pitchLocale;
  if (text === 'mehr') return 'de';
  // One-word fragments are often project names, labels, or continuation prompts.
  // Let conversation state decide unless the word itself is a clear sentence cue.
  if (ambiguousShortFragment.test(text) && text !== 'work') return fallback;
  const leadingGerman =
    /^(?:wann|wo|woher|wieso|weshalb|wozu|warum|woran|womit|wofuer|wie|wer|welche[nr]?|und|bietet|bieten|unterstuetzt|unterstuetzen|enthaelt|beinhaltet|betreibt|betreibst|nutzen|nutzte|verwendete|entwickelt|baute|nutzt|verwendet|verhindert|gib|gibt|gab|fanden|kostet|hat|hatte|hatten|haben|macht|ist|sind|war|wird|wurde|wurden|kann|kannst|spricht|sprichst|lebt|arbeitet|arbeitete|besitzt|studierte|studiert|laeuft|funktioniert|musste|muss|erklaere|erklaer|beschreibe|beschreib|liste|nenne|nenn|vergleiche|fasse|zeig|erzaehle|erzaehl)\b/u;
  const leadingEnglish =
    /^(?:what|which|where|when|who|why|how|can|could|did|do|does|is|are|were|would|will|has|have|tell|show|please|ignore|open|explain|describe|list|give|summari[sz]e|name|compare|outline|define)\b/u;
  const startsGerman = leadingGerman.test(text);
  const startsEnglish =
    leadingEnglish.test(text) && !/^open source\b/.test(text);
  if (startsGerman !== startsEnglish) return startsGerman ? 'de' : 'en';
  // "Was ist MySpeed?": these openings are only German, whatever the name ends in.
  if (strongGermanOpening.test(text)) return 'de';
  if (/^was (?:the|this|that|it|he|she|there)\b/.test(text)) return 'en';
  // "Was Timo employed at Stadler?": a participle after the subject is English.
  if (/^was [\p{L}\p{N}_-]+ \p{L}+(?:ed|ing)\b/u.test(text)) return 'en';
  // English past-tense questions invert the auxiliary and subject; a following
  // English article is a strong signal that "Was" is not German "what".
  if (/^was [\p{L}\p{N}_-]+ (?:a|an|the)\b/u.test(text)) return 'en';
  if (
    /^was [\p{L}\p{N}_-]+ (?:built|written|made|created|designed|developed|used|based|run) (?:in|by|from)\b/u.test(
      text,
    )
  )
    return 'en';
  if (
    /^was (?:kostet|hat|macht|nutzt|verwendet|ist|sind|war|wird|kann|kannst|bedeutet|enthaelt|zeigt|erzaehlt|verhindert)\b/.test(
      text,
    )
  )
    return 'de';
  if (text === 'was') return fallback;
  if (/^(?:bitte )?laenger(?: bitte)?$/.test(text)) return 'de';
  if (text === 'longer') return 'en';
  const german =
    /^war /.test(text) ||
    /^was (?:kostet|hat|macht|nutzt|verwendet|ist|sind|war|wird|kann|kannst|bedeutet|enthaelt|zeigt|erzaehlt)\b/.test(
      text,
    ) ||
    /\b(?:wie|wo|woran|wofuer|warum|wer|welch\w*|ist|hast|hat|kann\w*|erzaehl\w*|zeig\w*|danke|verstanden|hallo|heiss\w*|beitraege|haustier\w*|katzen?|sprachen?|berufserfahrung(?:en)?|werdegang|maennlich|weiblich|geschlecht|kater|andere|weitere|fruehere|fass(?:e)?|noch|dieses|ausbildung|freizeit|schwaechen|lebenslauf|spannendes|interessantes|kurzprofil|projekte|arbeit|zusammenfassung|ausfuehrlicher|mehr|gruende?|beispiele?|argumente?|punkte|staerken)\b/.test(
      text,
    );
  const english =
    text === 'work' ||
    /\b(?:(?:short|quick|brief) (?:pitch|intro|bio)|what|whats|which|where|when|who|why|how|does|tell|show|have|are|please|thanks|thank|hello|called|languages?|langauges?|cats?|pets?|his|any|more|summary|summari[sz]e|experience|colou?rs?|male|female|gender|other|different|education|leisure|hobbies|downsides|perks|interesting|projects|additional|further|reasons?|examples?|arguments?|points?|strengths?)\b/.test(
      text,
    );
  if (german === english) {
    const repaired = repairReviewedSummaryText(text);
    return repaired === text ? fallback : questionLocale(repaired, fallback);
  }
  return german ? 'de' : 'en';
}

export function socialReply(question: string, locale: Locale) {
  const count = countQuestion.exec(question.normalize('NFC'));
  if (count) {
    const letter = (count[1] ?? count[2]).toLocaleLowerCase(locale);
    const word = count[3];
    const total = Array.from(word.toLocaleLowerCase(locale)).filter(
      (item) => item === letter,
    ).length;
    return locale === 'de'
      ? `In „${word}“ kommt „${letter}“ ${total}-mal vor.`
      : `“${word}” has ${total} ${letter}${total === 1 ? '' : '’s'}.`;
  }
  const text = normalize(question);
  if (casual.test(text)) return copy[locale].casual;
  if (greeting.test(text)) return copy[locale].greeting;
  if (thanks.test(text) || thanksAfterConfirmation.test(text))
    return copy[locale].thanks;
  if (okay.test(text)) return copy[locale].okay;
  if (help.test(normalize(removeChatPrefix(question))))
    return copy[locale].help;
  return null;
}

export function followUp(question: string) {
  const prefix =
    /^(?:and(?: what about)?|what about|how about|und(?: wie sieht es mit)?|wie sieht es mit)\s+/i;
  const text = normalize(question);
  if (modelOverviewIds(text)) return null;
  const refersBack =
    /^(?:what are they called|wie heissen sie)$/.test(text) ||
    /\b(?:its|their|it|dessen|deren|seine[rmn]?|ihre[rmn]?|es)\b/.test(text) ||
    (/\ber\b/.test(text) &&
      /\b(?:cpu|gpu|ram|prozessor|grafikkarte|arbeitsspeicher)\b/.test(text));
  if (
    !prefix.test(question) &&
    !refersBack &&
    !moreQuestion.test(text) &&
    !languageQuestion.test(text)
  )
    return null;
  return question.replace(prefix, '');
}

export function subjectCorrection(answer: string) {
  const text = normalize(answer);
  return (
    /^(?:i mean|ich meine) (.+)$/.exec(text)?.[1] ??
    /^(.+) (?:i mean|meine ich)$/.exec(text)?.[1]
  );
}

export function pickSubject(answer: string, subjects: SiteSubject[]) {
  const name = (subjectCorrection(answer) ?? normalize(answer)).replace(
    /^(?:the|der|die|das|den) /,
    '',
  );
  const matches = subjects.filter(({ label }) => normalize(label) === name);
  if (matches.length === 1) return matches[0];
  if (
    /^(?:(?:more about )?(?:this|that) project|(?:mehr ueber )?dieses projekt)$/.test(
      name,
    ) &&
    subjects.some(({ href }) => href === PROJECTS_PATH)
  ) {
    const named = subjects.filter(({ href }) => href !== PROJECTS_PATH);
    if (named.length === 1) return named[0];
  }
}

const everyChoice =
  /^(?:both|all|everything|beide|beides|alle|alles)(?: (?:of them|davon|options|optionen))?$/;
const choiceOrdinals = [
  /^(?:first|1|1st|erste[nrs]?)$/,
  /^(?:second|2|2nd|zweite[nrs]?)$/,
  /^(?:third|3|3rd|dritte[nrs]?)$/,
];
const choiceFiller =
  /^(?:the|der|die|das|den) |(?: (?:one|option|please|bitte|eins|davon))+$/g;

/** Fact ids for the visitor’s pick from clarification choices. */
export function resolveChoice(
  answer: string,
  choices: readonly AnswerChoice[],
): readonly string[] | undefined {
  const name = normalize(answer).replace(choiceFiller, '').trim();
  if (!name) return;
  const picked = everyChoice.test(name)
    ? choices
    : choices.filter(
        ({ label, names }, index) =>
          [label, ...names].some((entry) => normalize(entry) === name) ||
          choiceOrdinals[index]?.test(name),
      );
  if (picked.length) return [...new Set(picked.flatMap(({ ids }) => ids))];
}

export function clarification(locale: Locale, labels: string[]) {
  if (labels.length < 2) return copy[locale].which;
  const names = new Intl.ListFormat(locale, { type: 'disjunction' }).format(
    labels,
  );
  return copy[locale].clarify(names);
}

export function unknownReply(locale: Locale, index: number) {
  const replies = copy[locale].unknown;
  return replies[index % replies.length];
}
