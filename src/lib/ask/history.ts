import { facts, normalize } from './catalog.ts';

export const MAX_HISTORY_BYTES = 2_000;
/** The most catalogue facts one presented turn may name. */
export const MAX_TURN_CLAIMS = 12;
const KNOWN_FACT_IDS: ReadonlySet<string> = new Set(facts.map(({ id }) => id));
const RECENT_TURNS = 2;
const EXCERPT_LENGTH = 240;
const encoder = new TextEncoder();
const filler = new Set(
  'about again called earlier first for from how its machine mention mentioned one tell that the their this timo use used was what when where which who with you your das dem den der dessen die ein fuer hast hiess ich ist mit neben noch nochmal rechner sagt sagte timo ueber und vorher vorhin war was welche welcher wie zum zur'.split(
    ' ',
  ),
);

export interface ChatTurn {
  question: string;
  answer: string;
  /**
   * The catalogue facts the turn presented, in display order. This is the
   * subject a follow-up carries; the answer text is never searched for it.
   */
  claimIds?: string[];
}

export const greeting =
  /^(?:hey|hi|hello|yo|hallo|moin|hoi|servus)(?: there| zusammen)?$/;
export const casual =
  /^(?:(?:yo|hey|hi|hallo) )?(?:what s up|whats up|what up|wassup|sup|how (?:are you|s it going)|wie geht s|wie geht es dir|was geht|alles klar)$/;
export const thanks =
  /^(?:thanks|thank you|cheers|cool|nice|great|thanks a lot|vielen dank|danke(?: schoen| dir)?|super)(?: very much| that helps| das hilft)?$/;
export const thanksAfterConfirmation =
  /^(?:(?:ah|oh|ach) )?(?:(?:yes|yeah|yep|ja) )?(?:that ?s (?:exactly )?what i meant |(?:genau )?das meinte ich )?(?:thanks(?: a lot)?|thank you(?: very much)?|danke(?: dir| schoen)?|vielen dank)$/;
export const okay = /^(?:ok(?:ay)?|got it|verstanden|gern)$/;

/**
 * Social turns (greetings, thanks, “ok”) that never set the subject of a
 * follow-up. Matches normalized text; shared by every follow-up route.
 */
export const acknowledgement = new RegExp(
  [greeting, casual, thanks, thanksAfterConfirmation, okay]
    .map(({ source }) => '(?:' + source + ')')
    .join('|'),
);

/** The latest turn that is not a social acknowledgement. */
export function lastSubstantiveTurn<T extends ChatTurn>(history: readonly T[]) {
  return history.findLast(
    ({ question }) => !acknowledgement.test(normalize(question)),
  );
}

// “Is there …” and “Gibt es …” open independent questions.
const existential =
  /\b(?:is there|are there|was there|were there|gibt es|gab es)\b/g;
const backReference =
  /^(?:and|und|what about|how about|wie sieht es mit)\b|\b(?:that|there|it|its|they|them|their|those|dort|dabei|damals|dafuer|dazu|damit|daran|darauf|davon|es|dessen|deren|(?:war|ist|wird|wurde|hat|macht) das)\b|\b(?:er|man|timo) sie\b|\bdas$/;

/** Whether normalized terms lean on the previous answer: “And …”, “that”, “dort”. */
export function refersBack(terms: string) {
  return backReference.test(terms.replace(existential, ' '));
}

/** An explicit change of subject, which ends a follow-up. Normalized terms. */
export const subjectChange =
  /^(?:(?:a )?(?:new|different|other) (?:topic|question|subject)|something else|(?:ein )?(?:anderes|neues) thema|(?:eine )?(?:andere|neue) frage|themawechsel)\b/;

/** Removes a leading greeting or thanks: “Hi, why hire Timo?”. */
export function removeChatPrefix(question: string) {
  return question.replace(
    /^(?:hey|hi|hello|yo|hallo|moin|hoi|servus|thanks|thank you|danke(?: dir)?)[,!]\s+/i,
    '',
  );
}

interface TaggedTurn extends ChatTurn {
  subjects?: readonly { label: string }[];
  evidence?: readonly string[];
}

function terms(text: string) {
  return new Set(
    normalize(text)
      .split(' ')
      .filter((word) => word.length >= 3 && !filler.has(word)),
  );
}

function overlap(query: ReadonlySet<string>, text: string) {
  const words = terms(text);
  return [...query].filter((word) => words.has(word)).length;
}

export function findEarlierTurn<T extends TaggedTurn>(
  turns: readonly T[],
  cue: string,
) {
  const query = terms(cue);
  if (!query.size) return undefined;
  return turns.findLast(
    ({ question, answer, subjects, evidence }) =>
      overlap(
        query,
        [
          question,
          answer,
          ...(evidence ?? []),
          ...(subjects?.map(({ label }) => label) ?? []),
        ].join(' '),
      ) === query.size,
  );
}

function excerpt(text: string, query: ReadonlySet<string>) {
  if ([...text].length <= EXCERPT_LENGTH) return text;
  const sentences = text.split(/(?<=[.!?])\s+/);
  const relevant = sentences.reduce(
    (best, sentence) =>
      overlap(query, sentence) > overlap(query, best) ? sentence : best,
    '',
  );
  return [...(relevant || text)].slice(0, EXCERPT_LENGTH).join('');
}

function bytes(value: unknown) {
  return encoder.encode(JSON.stringify(value)).length;
}

export function selectChatHistory(
  turns: ChatTurn[],
  question: string,
  anchorIndex?: number,
) {
  if (bytes(turns) <= MAX_HISTORY_BYTES) return turns;
  const query = terms(question);
  const priority = turns
    .map((turn, index) => ({
      turn,
      index,
      anchor: index === anchorIndex,
      recent: index >= turns.length - RECENT_TURNS,
      score: overlap(query, turn.question + ' ' + turn.answer),
    }))
    .sort(
      (a, b) =>
        Number(b.anchor) - Number(a.anchor) ||
        Number(b.recent) - Number(a.recent) ||
        (a.recent ? 0 : b.score - a.score) ||
        b.index - a.index,
    );
  const selected = new Map<number, ChatTurn>();
  let size = bytes([]);
  for (const { turn, index } of priority) {
    const available = MAX_HISTORY_BYTES - size - Number(selected.size > 0);
    const entry: ChatTurn = {
      question: excerpt(turn.question, query),
      answer: excerpt(turn.answer, query),
      ...(turn.claimIds ? { claimIds: turn.claimIds } : {}),
    };
    const length = bytes(entry);
    if (length <= available) {
      size = MAX_HISTORY_BYTES - available + length;
      selected.set(index, entry);
    }
  }
  return [...selected].sort(([a], [b]) => a - b).map(([, turn]) => turn);
}

const FIRST_ORDINAL = '(?:first|erste[nr]?)';
const LAST_ORDINAL = '(?:last|previous|latest|letzte[nr]?|vorherige[nr]?)';
const ANSWER_NOUN = '(?:answer|reply|antwort)';
const POSSESSIVE = '(?:your|the|deine|die)';
const POLITE = '(?:(?:please|bitte) )?';
const REPEAT_VERB =
  '(?:repeat|show|say|give me|wiederhole|zeig(?: mir)?|nenn(?: mir)?|sag(?: mir)?)';
const REPEAT_INFINITIVE = '(?:wiederholen|zeigen|nennen|sagen)';
const AGAIN = '(?: (?:again|nochmal|noch einmal|bitte))*';

/**
 * The ways to ask for an earlier answer of this chat: "What was your last
 * answer?", "Can you repeat the first answer you gave?", "Wie lautete deine
 * letzte Antwort?", "Wiederhole deine erste Antwort". Always the whole
 * question: a fact about a "last project" is not a recall.
 */
function answerRecall(ordinal: string, extra: readonly string[]) {
  const answer = `${POSSESSIVE} ${ordinal} ${ANSWER_NOUN}`;
  const forms = [
    `(?:what|which|was|wie) (?:was|were|is|war|lautete|ist) ${answer}(?: you (?:gave|wrote))?`,
    `what ${ordinal} ${ANSWER_NOUN} did you give`,
    `${POLITE}(?:(?:can|could) you ${POLITE})?${REPEAT_VERB} ${answer}(?: you (?:gave|wrote))?${AGAIN}`,
    `(?:kannst|koenntest) du ${POLITE}${answer}${AGAIN} ${REPEAT_INFINITIVE}${AGAIN}`,
    ...extra,
  ];
  return new RegExp(`^(?:${forms.join('|')})$`);
}

export function recallChat<T extends TaggedTurn>(question: string, turns: T[]) {
  const text = normalize(question);
  if (
    /^(?:what did i ask first|what was my first question|what did we start with|was habe ich zuerst gefragt|was war meine erste frage)$/.test(
      text,
    )
  )
    return { field: 'question', turn: turns[0] } as const;
  if (
    /^(?:what (?:was|did i ask in) my (?:last|previous) question|what did i (?:just|last) ask|was habe ich (?:gerade|zuletzt) gefragt|was war meine letzte frage)$/.test(
      text,
    )
  )
    return { field: 'question', turn: turns.at(-1) } as const;
  if (answerRecall(FIRST_ORDINAL, ['what did you say first']).test(text))
    return { field: 'answer', turn: turns[0] } as const;
  if (
    answerRecall(LAST_ORDINAL, [
      'what did you just say',
      'was hast du (?:gerade|zuletzt) (?:gesagt|geantwortet)',
    ]).test(text)
  )
    return { field: 'answer', turn: turns.at(-1) } as const;
  const earlierProject =
    /^(?:which|what) (?:project|machine) did (?:i ask|we talk) about (?:earlier|before)(?: and (.+))?$/.exec(
      text,
    );
  if (earlierProject)
    return {
      field: 'answer',
      turn: earlierProject[1]
        ? findEarlierTurn(turns, earlierProject[1])
        : turns.findLast(({ subjects }) => subjects?.length),
    } as const;
  const cue =
    /^(?:what did you (?:say|tell me)(?: earlier)? about|repeat what you said about) (.+?)(?: earlier| before)?$/.exec(
      text,
    )?.[1] ??
    /^(?:was hast du (?:(?:vorhin|vorher) )?ueber|wiederhole was du ueber) (.+?) (?:gesagt|erzaehlt)(?: hast)?$/.exec(
      text,
    )?.[1];
  return cue
    ? ({ field: 'answer', turn: findEarlierTurn(turns, cue) } as const)
    : null;
}

/**
 * The IDs of a reply's claims that a chat history may carry: catalogue facts
 * only (a local pet answer has none), unique, at most MAX_TURN_CLAIMS.
 */
export function presentedClaimIds(claims: readonly { id: string }[]) {
  return [...new Set(claims.map(({ id }) => id))]
    .filter((id) => KNOWN_FACT_IDS.has(id))
    .slice(0, MAX_TURN_CLAIMS);
}

/** Known catalogue fact IDs, unique, at most MAX_TURN_CLAIMS. */
export function isClaimIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_TURN_CLAIMS &&
    new Set(value).size === value.length &&
    value.every((id) => typeof id === 'string' && KNOWN_FACT_IDS.has(id))
  );
}

export function isChatHistory(value: unknown): value is ChatTurn[] {
  return (
    Array.isArray(value) &&
    bytes(value) <= MAX_HISTORY_BYTES &&
    value.every((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false;
      const { question, answer, claimIds, ...extra } = entry as ChatTurn;
      if (Object.keys(extra).length) return false;
      if ('claimIds' in entry && !isClaimIds(claimIds)) return false;
      return [question, answer].every(
        (text) =>
          typeof text === 'string' &&
          text.trim().length > 0 &&
          text.isWellFormed(),
      );
    })
  );
}
