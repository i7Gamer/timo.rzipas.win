// The few turns the page answers itself, without asking the gateway: greetings,
// a change of language and CV downloads. Every pattern matches a whole message
// or errs towards the gateway, which also understands these questions.
import type { Locale } from '../../i18n';
import { normalize } from './catalog.ts';

const copy = {
  en: {
    greeting:
      'Hey! I can tell you about Timo’s projects, work, or homelab. What are you curious about?',
    thanks: 'You’re welcome!',
    okay: 'Okay. Ask me anything else about Timo.',
    help: 'Ask me what Timo built, what he does at Abacus, or how he runs his homelab. Follow-up questions are welcome.',
    unknown: [
      'I couldn’t find that in Timo’s portfolio. Pick a topic below or ask about one of his projects, his work, or his homelab.',
      'I’m not sure about that one. Try a topic below or name the project you’re interested in.',
    ],
    language: 'Okay, I’ll answer in English from now on.',
    cv: 'Here is Timo’s CV:',
    cvFile: { en: 'Download PDF (English)', de: 'Download PDF (German)' },
  },
  de: {
    greeting:
      'Hey! Ich erzähle dir gern von Timos Projekten, seiner Arbeit oder seinem Homelab. Was interessiert dich?',
    thanks: 'Gern!',
    okay: 'Alles klar. Frag mich gern etwas anderes über Timo.',
    help: 'Frag mich, was Timo gebaut hat, was er bei Abacus macht oder wie er sein Homelab betreibt. Du kannst auch nachfragen.',
    unknown: [
      'Dazu finde ich in Timos Portfolio nichts. Wähle unten ein Thema oder frag nach seinen Projekten, seiner Arbeit oder seinem Homelab.',
      'Da bin ich mir nicht sicher. Probier ein Thema unten oder nenn das Projekt, das dich interessiert.',
    ],
    language: 'Alles klar, ich antworte ab jetzt auf Deutsch.',
    cv: 'Hier ist Timos Lebenslauf:',
    cvFile: {
      en: 'PDF herunterladen (Englisch)',
      de: 'PDF herunterladen (Deutsch)',
    },
  },
} as const;

const greeting =
  /^(?:hey|hi|hello|yo|hallo|moin|hoi|servus|gruee?zi|guten (?:tag|morgen|abend)|good (?:morning|evening|afternoon))(?: there| zusammen)?$/;
const thanks =
  /^(?:ok(?:ay)? )?(?:thanks|thank you|thx|cheers|cool|nice|great|perfect|super|perfekt|(?:vielen )?dank|danke)(?: a lot| very much| schoen| dir| you)?$/;
const okay = /^(?:ok(?:ay)?|got it|i see|verstanden|alles klar)$/;
const help =
  /^(?:help|hilfe|what can (?:you do|i ask(?: you)?)|what do you know|was kannst du|was kann ich (?:dich )?fragen|was weisst du)$/;

export function socialReply(question: string, locale: Locale) {
  const text = normalize(question);
  if (greeting.test(text)) return copy[locale].greeting;
  if (thanks.test(text)) return copy[locale].thanks;
  if (okay.test(text)) return copy[locale].okay;
  if (help.test(text)) return copy[locale].help;
  return null;
}

/** Alternates between the replies, so a second gap does not read as a loop. */
export function unknownReply(locale: Locale, count: number) {
  const replies = copy[locale].unknown;
  return replies[count % replies.length];
}

const languageSwitch =
  /^(?:(?:please|bitte|can you|could you|kannst du|koenntest du) )*(?:(?:answer|reply|respond|speak|write|continue|antworte|antworten|schreib|schreibe|sprich) )?(?:(?:please|bitte) )?(?:in|auf) (english|englisch|german|deutsch)(?: (?:please|bitte|antworten|schreiben|sprechen|weiter))*$/;

/** The language a message only asks the replies to be in, or null. */
export function replyLanguage(question: string): Locale | null {
  const language = languageSwitch.exec(normalize(question))?.[1];
  if (!language) return null;
  return language.startsWith('engl') ? 'en' : 'de';
}
export const languageReply = (locale: Locale) => copy[locale].language;

const words = (list: string) => new Set(list.split(' '));
// Words only one of the two languages uses. "was", "in" and "so" are both.
const englishWords = words(
  'a about and any are can could did do does for from has have he hello his how i is it me my of on other please s she show tell thanks that the their there they this to what when where which who why will with would you your',
);
const germanWords = words(
  'als am auch auf aus bei bitte dein deine dem den der des die das dazu du ein eine einem einen einer er erzaehl erzaehle es fuer gibt haben hallo hast hat ich ihm ihn ihr im ist kann kannst kennt kostet lebt macht mehr mein mir mit nach nicht noch nutzt oder sein seine seinem seinen seiner seit sie sind sucht ueber und verwendet vom von war waren wann warum welche welchem welchen welcher welches wer wie wo wofuer womit woran wohnt wurde zeig zeige zu zum zur',
);

/** The language a question is written in; `fallback` when it could be either. */
export function questionLocale(question: string, fallback: Locale): Locale {
  const terms = normalize(question).split(' ');
  const count = (known: Set<string>) =>
    terms.filter((term) => known.has(term)).length;
  const difference = count(germanWords) - count(englishWords);
  if (difference) return difference > 0 ? 'de' : 'en';
  return /[äöüß]/i.test(question) ? 'de' : fallback;
}

const cvName =
  /\b(?:cvs?|resumes?|curriculum vitae|lebenslauf(?:e?s)?|lebenslaeufe)\b/;
const fileWish =
  /\b(?:download\w*|send|get|have|show|see|view|open|give|find|share|links?|pdfs?|copy|herunterladen|lade|schick\w*|gib|geben|zeig\w*|haben|bekommen|sehen|find\w*|oeffne\w*)\b/;
const contentQuestion =
  /\b(?:which|what|who|when|why|how|tell|say|says|summar\w*|list\w*|welche\w*|was|wer|wann|warum|wie|sag\w*|steht|stehen|fass\w*|zusammen\w*|erzaehl\w*)\b/;
/** "CV", "Lebenslauf bitte", "his CV please": the file, not a question. */
const SHORT_WISH_WORDS = 3;

/**
 * Whether a message mentions the CV. Both files are then offered; `fileOnly`
 * means they are the whole answer, `order` puts the language asked for first.
 */
export function cvRequest(question: string, locale: Locale) {
  const text = normalize(question);
  if (!cvName.test(text)) return null;
  const german = /\b(?:german|deutsch\w*)\b/.test(text);
  const english = /\b(?:english|englisch\w*)\b/.test(text);
  const first = german === english ? locale : german ? 'de' : 'en';
  const order: Locale[] = first === 'de' ? ['de', 'en'] : ['en', 'de'];
  const fileOnly =
    !contentQuestion.test(text) &&
    (fileWish.test(text) || text.split(' ').length <= SHORT_WISH_WORDS);
  return { fileOnly, order };
}
export const cvLead = (locale: Locale) => copy[locale].cv;
export const cvFileLabel = (locale: Locale, file: Locale) =>
  copy[locale].cvFile[file];
