import {
  documentAnswer,
  exampleMatch,
  facts,
  normalize,
  outOfScope,
  sources,
  MAX_CLAIMS,
  PROJECT_OVERVIEW_IDS,
  type AskResult,
  type AskStatus,
  type Fact,
} from '../../src/lib/ask/catalog.ts';
import { corpusVersion } from '../../src/lib/ask/version.ts';
import {
  careerCandidates,
  careerFollowUpScope,
  isEmployerScope,
} from '../../src/lib/ask/career.ts';
import {
  approvedAnswer,
  asksAboutAICoding,
  asksUnsupportedDetail,
  combineReviewedClauses,
  modelOverviewIds,
  needsDatedWorkEvidence,
  needsCompoundSelection,
  profileFollowUp,
  topicMoreIds,
  asksCvLanguages,
  profileHighlightIds,
  profileQuestionNote,
  questionClauses,
  retrievalQueries,
  reviewedCompoundClauses,
  reviewedFactId,
  summaryOverviewIds,
  type ReviewedCompoundClause,
  WORK_EXPERIENCE_IDS,
} from '../../src/lib/ask/reviewed-questions.ts';
import type { ChatTurn } from '../../src/lib/ask/history.ts';
import { resolveTurn } from '../../src/lib/ask/turn-subject.ts';
import {
  asksDetail,
  statesAskedDetail,
  unrecordedDetail,
} from '../../src/lib/ask/recorded-details.ts';
import {
  namesEvent,
  namesUnsupportedMeasure,
} from '../../src/lib/ask/requested-attribute.ts';
import {
  coversRequest,
  namesOnlyLookalike,
  retainEvidence,
  staysOnSubject,
} from '../../src/lib/ask/evidence-rule.ts';
import {
  projectCandidates,
  projectFollowUp,
  PROJECT_OVERVIEW_PATTERNS,
} from '../../src/lib/ask/project-context.ts';
import { isSingleTypo } from '../../src/lib/ask/spelling.ts';
import {
  topicExpansion,
  isTopicCandidate,
  topicCandidates,
} from '../../src/lib/ask/topics.ts';
import type { Locale } from '../../src/i18n';

export const MAX_CANDIDATES = 6;
const MIN_SPELLING_LENGTH = 5;
const portfolioReference =
  /\b(?:timo|rzipa|portfolio|he|him|his|er|ihn|ihm|sein(?:e|en|er|em|es)?)\b/;
const employerInWorkQuestion =
  /\b(?:work|jobs?|roles?|positions?|employment|internships?|berufserfahrung|stellen?|praktika|gearbeitet)\b.*?\b(?:at|bei) (.+)$/;
// Facts that answer only their own narrow question stay out of broad pools.
const generalFacts = facts.filter(({ explicitOnly }) => !explicitOnly);
const publicFactIds = generalFacts.map(({ id }) => id);
const retrievalWords = new Set(
  [
    'work experience professional experience career history berufserfahrung beruflichen werdegang',
    ...Object.values(sources).flatMap(({ topics }) => topics),
    ...facts.flatMap(({ aliases, standalone }) => [
      ...aliases,
      ...(standalone ?? []),
    ]),
  ].flatMap((phrase) => normalize(phrase).split(' ')),
);

function recoverSpelling(terms: string) {
  return terms
    .split(' ')
    .map((word) => {
      if (word.length < MIN_SPELLING_LENGTH || retrievalWords.has(word))
        return word;
      const matches = [...retrievalWords].filter(
        (candidate) =>
          candidate[0] === word[0] && isSingleTypo(word, candidate),
      );
      return matches.length === 1 ? matches[0] : word;
    })
    .join(' ');
}

export function broadEvidencePool(question: string) {
  const terms = normalize(question);
  const employer = employerInWorkQuestion.exec(terms)?.[1];
  if (!employer) return portfolioReference.test(terms) ? publicFactIds : [];
  return generalFacts
    .filter(({ sourceId }) => {
      const source = sources[sourceId];
      return [...source.topics, ...Object.values(source.label)].some((label) =>
        (' ' + normalize(label) + ' ').includes(' ' + employer + ' '),
      );
    })
    .map(({ id }) => id);
}

type Selection = { status: AskStatus | 'clarify'; slots: number[] };
export type SelectFacts = (
  question: string,
  locale: Locale,
  candidates: Fact[],
  signal: AbortSignal,
  history?: readonly ChatTurn[],
  clarifyAbout?: string,
) => Promise<unknown>;

const reviewedQuestions = [
  {
    id: 'spotify-rewrite',
    questions: [
      'Was the Spotify tracker an original project or a rewrite?',
      'War SpotifyTracker ein eigenes Projekt oder eine Neuentwicklung?',
    ],
  },
  {
    id: 'spotify-reconciliation-example',
    questions: [
      'What was a tricky SpotifyTracker bug?',
      'How did SpotifyTracker stop duplicate plays after a long pause?',
      'Welchen schwierigen Fehler hat Timo in SpotifyTracker behoben?',
      'Wie verhindert SpotifyTracker doppelte Wiedergaben nach einer langen Pause?',
    ],
  },
  {
    id: 'hearthcoil-game',
    questions: ['What inspired Hearthcoil?', 'Was hat Hearthcoil inspiriert?'],
  },
  {
    id: 'hearthcoil-contribution',
    questions: [
      'How does Timo develop attack animations?',
      'How does Timo make attack animation references for Hearthcoil?',
      'Wie erstellt Timo Animationsreferenzen für Hearthcoil?',
    ],
  },
  {
    id: 'hearthcoil-playtest',
    questions: [
      'How does Timo playtest Hearthcoil?',
      'Wie testet Timo Hearthcoil im Spiel?',
    ],
  },
  {
    id: 'abacus-recognition',
    questions: [
      'Did Timo develop automatic document recognition at Abacus?',
      'Hat Timo die automatische Belegerkennung bei Abacus entwickelt?',
    ],
  },
];

// These whole-question patterns cover broad requests that have direct evidence.
// Keep them narrow so a specific or unsupported premise still reaches selection.
const overviews = [
  {
    patterns: PROJECT_OVERVIEW_PATTERNS,
    ids: PROJECT_OVERVIEW_IDS,
  },
  {
    patterns: [
      'what (?:work |professional )?experience (?:does timo have|do you have)',
      'what (?:does timo do|do you do)(?: for a living)?',
      '(?:give me (?:a quick |a brief |an )?overview of|summari[sz]e|tell me about) what (?:you do|timo does)(?: for a living)?',
      '(?:tell me about|walk me through) (?:your|timo s|his) (?:work|experience|career)',
      'who is timo(?: rzipa)?',
      'was (?:macht timo|machst du)(?: beruflich)?',
      'welche (?:berufs)?erfahrung (?:hat timo|hast du)',
      'erzaehl mir von (?:deiner|timos|seiner) (?:arbeit|berufserfahrung)',
    ],
    ids: WORK_EXPERIENCE_IDS,
  },
  {
    patterns: [
      'what (?:is|s) (?:your|timo s|his) (?:technical|software engineering) background',
      'tell me about (?:your|timo s|his) (?:technical|software engineering) background',
      'was ist (?:dein|sein|timos) technischer hintergrund',
    ],
    ids: ['cv-degree', 'abacus-workflow', 'spotify-python'],
  },
  {
    patterns: [
      'what experience (?:do you have|does timo have) (?:with|in) (?:software |automated )?testing',
      'how (?:do you|does timo) test (?:your|his) (?:code|software)',
      'welche erfahrung (?:hast du|hat timo) mit (?:softwaretests|testen|automatisierten tests)',
    ],
    ids: ['abacus-reviews-tests', 'hearthcoil-rules-testing'],
  },
  {
    patterns: [
      'how (?:did you|did timo) make (?:the )?(?:fights|combat) easier to test',
      'wie (?:hast du|hat timo) (?:die )?(?:kaempfe|das kampfverhalten) leichter testbar gemacht',
    ],
    ids: ['hearthcoil-rules-testing'],
  },
  {
    patterns: [
      'tell me more about (?:the game )?hearthcoil',
      'erzaehl mir mehr (?:von|ueber) hearthcoil',
      'mir mehr (?:von|ueber) hearthcoil erzaehlen',
    ],
    ids: [
      'hearthcoil-game',
      'hearthcoil-contribution',
      'hearthcoil-rules-testing',
    ],
  },
  {
    patterns: [
      'how (?:do you|does timo) keep (?:several |multiple )?coding agents on track',
      'how (?:do you|does timo) (?:coordinate|manage|track) (?:several |multiple )?coding agents',
      'wie (?:behaeltst du|behaelt timo) bei (?:mehreren )?coding agents den ueberblick',
      'wie (?:koordinierst du|koordiniert timo) (?:mehrere )?coding agents',
    ],
    ids: ['hearthcoil-supervisor', 'hearthcoil-supervisor-verification'],
  },
  {
    patterns: [
      '(?:give me (?:a quick |a brief |an )?overview of|summari[sz]e) what (?:timo did|you did|timo does|you do) at abacus',
      'zusammenfassen was (?:du|timo) bei abacus (?:machst|macht|gemacht hast|gemacht hat)',
    ],
    ids: ['abacus-workflow', 'abacus-reviews-tests'],
  },
  {
    patterns: [
      'what (?:programming )?languages (?:does (?:he|timo) use|do you use|does timo know)',
      'what technologies (?:does timo use|do you use)',
      'welche (?:programmier)?sprachen (?:nutzt|kennt|verwendet) timo',
      'welche (?:programmier)?sprachen (?:nutzt|kennst|verwendest) du',
    ],
    ids: ['abacus-workflow', 'spotify-python', 'tutto-stack'],
  },
].map(({ patterns, ids }) => ({
  question: wholeQuestion(patterns),
  ids,
}));

function wholeQuestion(patterns: string[]) {
  return new RegExp(
    '^(?:(?:can|could|would) you |(?:kannst|koenntest) du )?(?:please |bitte )?(?:' +
      patterns.join('|') +
      ')(?: please| bitte)?$',
  );
}

const topicOverviews = [
  { topic: 'spotify ?tracker|spotify stats tracker', id: 'spotify-rewrite' },
  { topic: 'abacus', id: 'abacus-workflow' },
  { topic: 'myspeed|my speed', id: 'myspeed-fork' },
  { topic: 'tutto', id: 'tutto-modes' },
  { topic: 'hearthcoil', id: 'hearthcoil-game' },
  { topic: 'hearthcoil supervisor', id: 'hearthcoil-supervisor' },
  { topic: 'carini', id: 'carini-team' },
  { topic: 'bachelor thesis|bachelorarbeit', id: 'bachelor-contribution' },
].map(({ topic, id }) => {
  const subject = '(?:' + topic + ')';
  return {
    id,
    question: wholeQuestion([
      '(?:what is|tell me about|was ist|erzaehl mir (?:von|ueber)) (?:the |your |deine |der |die |das )?' +
        subject,
      'what (?:did timo|did you|does timo|do you) (?:do|work on) (?:at|on|for) ' +
        subject,
      'was (?:macht timo|machst du) bei ' + subject,
      'was (?:hat timo|hast du) bei ' + subject + ' gemacht',
    ]),
  };
});

// These details are absent from the named public sources. Compound questions
// still reach the selector so it can return the supported part.
const missingDetails = [
  {
    topics: sources.abacus.topics,
    patterns: [
      /\b(?:ocr|recognition|beleg(?:erkennung|e)?)\b/,
      /\b(?:vendor|supplier|suppli(?:es|ed)|anbieter|lieferant|liefert|lieferte|hersteller)\b/,
    ],
  },
  {
    topics: sources.stadler.topics,
    patterns: [
      /\b(?:certificates?|zertifikat(?:e|en)?)\b/,
      /\b(?:vendor|supplier|suppli(?:es|ed)|sells|sold|issuer|issued|anbieter|lieferant|hersteller|stamm(?:t|en)|ausgestellt)\b/,
    ],
  },
  {
    topics: sources.myspeed.topics,
    patterns: [
      /\b(?:hosts?|hosted|hosting|gehostet|hosting anbieter)\b/,
      /\b(?:who|wer|cloud provider|cloud anbieter|hoster|anbieter)\b/,
    ],
  },
  {
    topics: sources.myspeed.topics,
    patterns: [
      /\b(?:project management (?:method|framework|process)|agile (?:method|framework|methode)|projektmanagementmethode)\b/,
    ],
  },
  {
    topics: sources.carini.topics,
    patterns: [
      /\b(?:programming language|programmiersprache)\b/,
      /\b(?:document view(?:er)?|dokumentenansicht)\b/,
    ],
  },
  {
    topics: sources.hearthcoil.topics,
    patterns: [
      /\b(?:release date|published|publishing studio|veroeffentlicht|veroeffentlichungsdatum)\b/,
    ],
  },
  {
    topics: sources.hearthcoil.topics,
    patterns: [
      /\b(?:suit|anzug)\b/,
      /\b(?:vendor|supplier|supplied|manufacturer|hersteller|lieferant)\b/,
    ],
  },
  {
    topics: [...sources.cv.topics, 'FH Vorarlberg'],
    patterns: [/\b(?:master(?: s)? degree|masterabschluss|masterstudium)\b/],
  },
];
/** Shortest word whose German inflection ending is stripped. */
const MIN_STEMMED_WORD = 5;
/** Letters that must remain after an ending is stripped. */
const MIN_STEM = 5;
/** German noun, adjective and plural endings, longest first. */
const INFLECTION_ENDINGS = ['en', 'em', 'es', 'e', 'n', 's'];
/** The declined forms of “this” (diese, diesem, dieser, …). */
const DECLINED_THIS = /^dies(?:e|es|em|en|er)$/;

/** A word without its inflection ending, so both forms compare equal. */
function stemWord(word: string) {
  if (DECLINED_THIS.test(word)) return 'dies';
  if (word.length < MIN_STEMMED_WORD) return word;
  const ending = INFLECTION_ENDINGS.find(
    (suffix) =>
      word.endsWith(suffix) && word.length - suffix.length >= MIN_STEM,
  );
  return ending ? word.slice(0, -ending.length) : word;
}

const stemmedPhrase = (phrase: string) =>
  phrase.split(' ').map(stemWord).join(' ');
/** Questions whose compared form is kept; the cache is reset when full. */
const MAX_CACHED_QUESTIONS = 500;
const questionForms = new Map<string, string>();
function questionStems(terms: string) {
  let forms = questionForms.get(terms);
  if (forms === undefined) {
    if (questionForms.size >= MAX_CACHED_QUESTIONS) questionForms.clear();
    forms = terms.split(' ').map(stemWord).join(' ');
    questionForms.set(terms, forms);
  }
  return forms;
}

function matchingLength(terms: string, aliases: readonly string[]) {
  const haystack = ' ' + questionStems(terms) + ' ';
  return Math.max(
    0,
    ...aliases.map((alias) => {
      const phrase = stemmedPhrase(normalize(alias));
      return haystack.includes(' ' + phrase + ' ')
        ? phrase.split(' ').length
        : 0;
    }),
  );
}

/** The fact a CV question about (spoken) languages is answered from. */
const SPOKEN_LANGUAGES_ID = 'portfolio-spoken-languages';

export function shortlist(question: string) {
  const terms = normalize(question);
  const development = asksAboutAICoding(terms);
  const thesisMethods =
    /\b(?:thesis|bachelorarbeit|abschlussarbeit)\b/.test(terms) &&
    /\b(?:methods?|techniques?|algorithms?|methoden?|verfahren)\b/.test(
      terms,
    ) &&
    /\b(?:schedul(?:e|es|ing)|terminanalyse|terminplan\w*|netzplan\w*)\b/.test(
      terms,
    );
  const cvLanguages = asksCvLanguages(terms);
  return facts
    .filter(({ id }) => !development || id !== 'tutto-coach')
    .map((fact) => {
      const topic = matchingLength(terms, sources[fact.sourceId].topics);
      const facet =
        matchingLength(terms, fact.aliases) ||
        Number(fact.id === 'bachelor-methods' && thesisMethods);
      const standalone =
        matchingLength(terms, fact.standalone ?? []) ||
        Number(cvLanguages && fact.id === SPOKEN_LANGUAGES_ID);
      const score = topic && facet ? 3 * topic + facet : standalone;
      return { fact, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES)
    .map(({ fact }) => fact);
}

/** Candidates the per-subject searches may add to the whole-question search. */
const ADDED_CANDIDATES = 2;

/**
 * The strict candidates of a question. The whole-question search keeps its
 * order; a compound question, one naming two subjects, or a follow-up pronoun
 * also searches each subject on its own, and the facts those searches add
 * (at most ADDED_CANDIDATES, round-robin) follow, within MAX_CANDIDATES. A
 * question without hits, or with one subject and no carried one, is searched
 * as a whole and nothing is added.
 */
export function clauseShortlist(
  question: string,
  history: readonly ChatTurn[] = [],
  focusIds: readonly string[] = [],
) {
  const whole = shortlist(question);
  if (!whole.length) return whole;
  const queries = retrievalQueries(
    questionClauses(question),
    carriedSubject(question, history, focusIds),
  );
  const lists = queries.map(shortlist);
  const added = new Map<string, Fact>();
  for (let rank = 0; rank < MAX_CANDIDATES; rank++)
    for (const list of lists)
      if (list[rank] && !whole.some(({ id }) => id === list[rank].id))
        added.set(list[rank].id, list[rank]);
  const extra = [...added.values()].slice(0, ADDED_CANDIDATES);
  return [...whole.slice(0, MAX_CANDIDATES - extra.length), ...extra];
}

function verifiedDecision(
  value: unknown,
  candidates: Fact[],
  canClarify: boolean,
) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { status, slots } = value as Selection;
  if (
    Object.keys(value).length !== 2 ||
    !['answer', 'partial', 'unknown', 'clarify'].includes(status) ||
    (status === 'clarify' && !canClarify) ||
    !Array.isArray(slots) ||
    slots.length > MAX_CLAIMS ||
    (status === 'unknown' || status === 'clarify') !== (slots.length === 0) ||
    new Set(slots).size !== slots.length ||
    slots.some(
      (slot) => !Number.isInteger(slot) || slot < 1 || slot > candidates.length,
    )
  )
    return null;
  return { status, matches: slots.map((slot) => candidates[slot - 1]) };
}

function prepareExactQuestion(
  question: string,
  locale: Locale,
  history: readonly ChatTurn[] = [],
  boundedOnly = false,
  focusIds: readonly string[] = [],
): ReturnType<typeof prepareExactQuestionOf> {
  // "Tell me about the first one" after a displayed list names that entry; a
  // bare year ("und 2016?") asks the previous question for that year.
  const resolved = resolveTurn(history, question, focusIds);
  const restated =
    resolved.kind === 'pick'
      ? resolved.question
      : resolved.kind === 'same' && resolved.restated;
  if (restated) return prepareExactQuestion(restated, locale, [], boundedOnly);
  return prepareExactQuestionOf(
    question,
    locale,
    history,
    boundedOnly,
    focusIds,
  );
}

function prepareExactQuestionOf(
  question: string,
  locale: Locale,
  history: readonly ChatTurn[] = [],
  boundedOnly = false,
  focusIds: readonly string[] = [],
) {
  const terms = profileFollowUp(normalize(question), history);
  const unknown = documentAnswer([], 'unknown', 'index', locale, corpusVersion);
  if (outOfScope.test(terms) || profileQuestionNote(terms, locale, question))
    return { fallback: unknown, candidates: [], semanticPool: [] };
  // A request for more after a broad topic answer continues that topic; it
  // takes priority over career follow-ups, as in the browser.
  const topicMore = topicMoreIds(terms, history);
  if (topicMore) {
    const more = topicMore.flatMap((id) =>
      facts.filter((fact) => fact.id === id),
    );
    return {
      fallback: more.length
        ? documentAnswer(more, 'answer', 'index', locale, corpusVersion)
        : unknown,
      candidates: [],
      semanticPool: [],
    };
  }
  const careerScope = careerFollowUpScope(terms, history);
  const approved = careerScope ? undefined : approvedAnswer(terms, question);
  const reviewed = (approved?.ids ?? []).flatMap((id) => {
    const fact = facts.find((entry) => entry.id === id);
    return fact ? [fact] : [];
  });
  if (approved && reviewed.length)
    return {
      fallback: documentAnswer(
        reviewed,
        approved.partial ||
          reviewed.length < approved.ids.length ||
          reviewed.some(({ partial }) => partial)
          ? 'partial'
          : 'answer',
        'index',
        locale,
        corpusVersion,
        approved.missing,
      ),
      candidates: [],
      semanticPool: [],
      ...(summaryOverviewIds(terms) && !approved.partial
        ? { summary: true }
        : {}),
    };
  const development = asksAboutAICoding(terms);
  if (
    needsDatedWorkEvidence(terms) ||
    (questionClauses(question).length <= 1 &&
      (development ||
        asksUnsupportedDetail(terms) ||
        asksUnrecordedTopicDetail(terms) ||
        missingDetails.some(
          ({ topics, patterns }) =>
            matchingLength(terms, topics) &&
            patterns.every((pattern) => pattern.test(terms)),
        )))
  ) {
    return { fallback: unknown, candidates: [], semanticPool: [] };
  }

  const highlightIds = profileHighlightIds(terms, history);
  if (highlightIds) {
    const candidates = highlightIds.flatMap((id) =>
      facts.filter((fact) => fact.id === id),
    );
    const [highlight] = candidates;
    return {
      fallback: highlight
        ? documentAnswer([highlight], 'answer', 'index', locale, corpusVersion)
        : unknown,
      candidates,
      semanticPool: [],
    };
  }

  if (careerScope) {
    const candidates = careerCandidates(history, careerScope);
    const fallbackCandidates = isEmployerScope(careerScope)
      ? candidates.slice(0, 1)
      : candidates;
    return {
      fallback: candidates.length
        ? documentAnswer(
            fallbackCandidates,
            fallbackCandidates.some(({ partial }) => partial)
              ? 'partial'
              : 'answer',
            'index',
            locale,
            corpusVersion,
          )
        : unknown,
      candidates,
      semanticPool: [],
    };
  }

  const projectContext = projectFollowUp(terms, history);
  if (projectContext) {
    const candidates = projectCandidates(history, projectContext.projectId);
    return {
      fallback:
        projectContext.listRequested && candidates.length
          ? documentAnswer(
              candidates,
              candidates.some(({ partial }) => partial) ? 'partial' : 'answer',
              'index',
              locale,
              corpusVersion,
            )
          : unknown,
      candidates,
      semanticPool: [],
    };
  }

  const overviewIds = modelOverviewIds(terms);
  if (overviewIds) {
    const details = overviewIds.flatMap((id) =>
      facts.filter((fact) => fact.id === id),
    );
    if (details.length)
      return {
        fallback: documentAnswer(
          details,
          'answer',
          'index',
          locale,
          corpusVersion,
        ),
        candidates: details,
        semanticPool: [],
      };
  }

  const direct = reviewedQuestions.find(({ questions }) =>
    questions.some((sample) => normalize(sample) === terms),
  );
  const overview = overviews.find(({ question }) => question.test(terms));
  const topic = topicOverviews.find(({ question }) => question.test(terms));
  const ids = overview?.ids ?? [
    exampleMatch(question)?.id ??
      reviewedFactId(terms) ??
      direct?.id ??
      topic?.id,
  ];
  const matches = ids.flatMap((id) => {
    const fact = facts.find((fact) => fact.id === id);
    return fact ? [fact] : [];
  });
  if (matches.length) {
    return {
      fallback: documentAnswer(
        matches,
        matches.some(({ partial }) => partial) ? 'partial' : 'answer',
        'index',
        locale,
        corpusVersion,
      ),
      candidates: [],
      semanticPool: [],
    };
  }
  if (boundedOnly)
    return {
      fallback: unknown,
      candidates: [],
      semanticPool: [],
      retrievalRequired: true,
    };
  const candidates = clauseShortlist(question, history, focusIds);
  // A back-reference whose previous turn presented no fact has no resolved
  // subject. Unless the question names a subject of its own (a specific
  // fact matches), it may rank only within the topics of that turn's
  // question and never searches the whole site: a global or broad-topic hit
  // would answer another subject.
  const turn = resolveTurn(history, question, focusIds);
  if (
    turn.kind === 'same' &&
    !turn.claimIds.length &&
    candidates.every(isTopicCandidate)
  ) {
    const pool = followUpPool(question, history, focusIds);
    return {
      fallback: unknown,
      candidates: [],
      semanticPool: pool,
      allowBroadSearch: false,
    };
  }
  const semanticPool = candidates.length ? [] : topicPool(terms);
  return {
    fallback: unknown,
    candidates,
    semanticPool,
    rescuePool: rescuePool(question, terms, candidates, history, focusIds),
    allowBroadSearch: !candidates.length && !semanticPool.length,
  };
}

/** Source topic phrases, longest first: they name a subject, not a request. */
const subjectPhrases = [
  ...new Set(
    Object.values(sources).flatMap(({ topics }) => topics.map(normalize)),
  ),
].sort((a, b) => b.length - a.length);

/** The terms without the topic phrases they name. */
function withoutSubjects(terms: string) {
  let rest = ` ${terms} `;
  for (const phrase of subjectPhrases)
    rest = rest.replaceAll(` ${phrase} `, '  ');
  return rest.trim().replaceAll(/\s+/g, ' ');
}

/** The head noun of a fact's facet: "methods" in "schedule analysis methods". */
const facetHead = (facet: string) => normalize(facet).split(' ').at(-1) ?? '';

/**
 * Whether an alias or facet head names the request in the words the visitor
 * used. A match that exists only after inflection stemming ("coding agent"
 * for the topic "coding agents") names the subject, not the relation asked
 * about ("counts as a passed test"), so it never suppresses the rescue.
 */
function namesRequest(request: string, heads: readonly string[]) {
  const words = ` ${request} `;
  return heads.some((head) => {
    const phrase = normalize(head);
    return phrase !== '' && words.includes(` ${phrase} `);
  });
}

/** One part of a question no strict hit answers, with the facts a ranker may add for it. */
export interface RescueClause {
  query: string;
  pool: readonly string[];
}

/**
 * Per uncovered clause, the facts of the named topics a ranker may add when
 * the strict candidates are weak hits for it: no alias or facet head matches
 * the clause outside the topic names ("…the site Timo made at HTL Dornbirn"
 * finds only the Matura through "htl" and "dornbirn"). A strong hit for one
 * clause never hides a weak or missing one in a compound question. A clause
 * naming no topic uses the topics of the whole question; questions naming no
 * topic are never widened.
 */
function rescuePool(
  question: string,
  terms: string,
  candidates: readonly Fact[],
  history: readonly ChatTurn[] = [],
  focusIds: readonly string[] = [],
): RescueClause[] {
  if (!candidates.length) return [];
  const clauses = questionClauses(question);
  const subjects = retrievalQueries(
    clauses,
    carriedSubject(question, history, focusIds),
  );
  const queries = subjects.length
    ? subjects
    : clauses.length > 1
      ? clauses
      : [question];
  return queries.flatMap((query) => {
    const clauseTerms =
      clauses.length > 1 || subjects.length ? normalize(query) : terms;
    const request = withoutSubjects(clauseTerms);
    // A strong hit of another subject never covers this one.
    const named = topicPool(clauseTerms);
    if (
      candidates.some(
        ({ sourceId, aliases, facet }) =>
          (!named.length ||
            matchingLength(clauseTerms, sources[sourceId].topics)) &&
          namesRequest(request, [...aliases, facetHead(facet)]),
      )
    )
      return [];
    // A clause of a compound question that describes its subject without
    // naming one is ranked among all public facts.
    const scope = named.length ? named : topicPool(terms);
    const widened = !scope.length && clauses.length > 1 ? publicFactIds : scope;
    const pool = widened.filter(
      (id) => !candidates.some((fact) => fact.id === id),
    );
    return pool.length ? [{ query, pool }] : [];
  });
}

export function prepareBoundedQuestion(
  question: string,
  locale: Locale,
  history: readonly ChatTurn[] = [],
  focusIds: readonly string[] = [],
) {
  const prepared = prepareExactQuestion(
    question,
    locale,
    history,
    true,
    focusIds,
  );
  const compound = prepareMixedCompound(question, prepared.fallback);
  return {
    ...prepared,
    retrievalRequired:
      Boolean(compound) ||
      ('retrievalRequired' in prepared && prepared.retrievalRequired),
    compound,
  };
}

/**
 * A detail (version, chapter, hardware) that no fact of the named project
 * states. Questions naming no project are left to retrieval.
 */
function asksUnrecordedTopicDetail(terms: string) {
  const pool = topicPool(terms);
  return pool.length > 0 && unrecordedDetail(terms, pool);
}

/** Ids of the general facts whose source topics the terms mention. */
function topicPool(terms: string) {
  const development = asksAboutAICoding(terms);
  return generalFacts
    .filter(
      ({ id, sourceId }) =>
        (!development || id !== 'tutto-coach') &&
        matchingLength(terms, sources[sourceId].topics),
    )
    .map(({ id }) => id);
}

/**
 * A follow-up that names no topic ("And which institution was that at?")
 * is ranked within the topics of the last substantive turn. Independent
 * questions and explicit subject changes keep the broad search.
 */
function followUpPool(
  question: string,
  history: readonly ChatTurn[],
  focusIds: readonly string[] = [],
) {
  const subject = referencedSubject(question, history, focusIds);
  return subject ? topicPool(subject) : [];
}

/**
 * The topics the last substantive turn presented (the sources of its claimed
 * facts), else its question; empty for independent questions.
 */
function carriedSubject(
  question: string,
  history: readonly ChatTurn[],
  focusIds: readonly string[] = [],
) {
  const resolved = resolveTurn(history, question, focusIds);
  return resolved.kind === 'same' ? resolved.subject : '';
}

/** The last substantive turn's question and topics, for a question that leans on it. */
function referencedSubject(
  question: string,
  history: readonly ChatTurn[],
  focusIds: readonly string[] = [],
) {
  const resolved = resolveTurn(history, question, focusIds);
  return resolved.kind === 'same' ? resolved.scope : undefined;
}

export function prepareQuestion(
  question: string,
  locale: Locale,
  history: readonly ChatTurn[] = [],
  focusIds: readonly string[] = [],
) {
  const exact = prepareExactQuestion(
    question,
    locale,
    history,
    false,
    focusIds,
  );
  const compound = prepareMixedCompound(question, exact.fallback);
  if (compound) {
    const ids = new Set(
      compound
        .filter(needsCompoundSelection)
        .flatMap(({ modelIds }) => modelIds),
    );
    return {
      ...exact,
      compound,
      candidates: facts
        .filter(({ id }) => ids.has(id))
        .slice(0, MAX_CANDIDATES),
    };
  }
  if (!exact.allowBroadSearch) return { ...exact, compound };
  const terms = normalize(question);
  const corrected = recoverSpelling(terms);
  const recovered =
    corrected === terms
      ? undefined
      : prepareExactQuestion(corrected, locale, history, false, focusIds);
  const ids = recovered?.fallback.claims.map(({ id }) => id) ?? [];
  const candidates = recovered?.candidates.length
    ? recovered.candidates
    : facts.filter(({ id }) => ids.includes(id));
  const semanticPool = recovered?.semanticPool.length
    ? recovered.semanticPool
    : candidates.length
      ? []
      : followUpPool(question, history, focusIds);
  return {
    ...exact,
    compound,
    // A question about Timo with nothing to match lets the selector pick a
    // broad topic or abstain. Questions naming another employer stay unknown.
    candidates:
      candidates.length ||
      semanticPool.length ||
      !portfolioReference.test(terms) ||
      employerInWorkQuestion.test(terms)
        ? candidates
        : topicCandidates(),
    semanticPool,
  };
}

/** Ranked facts kept beside the broad topic candidates. */
const RANKED_BESIDE_TOPICS = 2;

/**
 * Ranked facts plus broad topic candidates, so the selector can pick a
 * specific fact or a topic. Only the best ranked facts join the topics, which
 * keeps the prompt short. Ordinary candidates are returned unchanged.
 */
export function rankedWithTopics(
  ranked: readonly Fact[],
  candidates: readonly Fact[],
): Fact[] {
  if (candidates.some((fact) => !isTopicCandidate(fact)))
    return [...candidates];
  if (!candidates.length) return [...ranked];
  return [...ranked.slice(0, RANKED_BESIDE_TOPICS), ...candidates];
}

/**
 * Candidates for the selector. Broad topic candidates only reach it beside
 * ranked facts: with no ranker, a failed or timed-out ranker, or an empty
 * ranking, a topic would expand into an overview that answers a question it
 * never matched. Candidates with a specific fact are unchanged.
 */
export function selectorCandidates(
  ranked: readonly Fact[] | undefined,
  candidates: readonly Fact[],
): Fact[] {
  if (!candidates.length) return [...(ranked ?? [])];
  if (!candidates.every(isTopicCandidate)) return [...candidates];
  return ranked?.length ? rankedWithTopics(ranked, candidates) : [];
}

/** Selector candidates for a pool of fact ids, used without a ranker. */
export function poolCandidates(ids: readonly string[]) {
  return generalFacts
    .filter(({ id }) => ids.includes(id))
    .slice(0, MAX_CANDIDATES);
}

function prepareMixedCompound(question: string, fallback: AskResult) {
  if (
    fallback.status !== 'partial' ||
    !fallback.missing ||
    fallback.claims.length >= MAX_CLAIMS
  )
    return;
  const clauses = questionClauses(question);
  if (clauses.length <= 1) return;
  const parts = reviewedCompoundClauses(clauses, normalize(question));
  if (parts.some(needsCompoundSelection)) return parts;
}

/**
 * Whether a fact answers one part of the question: its own wording names
 * what the part asks, or it states the detail the part asks for ("…and when
 * was that?"). The project must be the part's subject (see `clauseScopes`).
 * A bare keyword ("Did Timo invent
 * Flask?") is retrieval evidence, not coverage.
 */
function factAnswersClause(fact: Fact, clause: string, scope: string) {
  const terms = normalize(clause);
  return Boolean(
    (matchingLength(terms, fact.aliases) ||
      statesAskedDetail(terms, [fact.id])) &&
    matchingLength(scope, sources[fact.sourceId].topics) &&
    factFitsClause(fact, terms),
  );
}

/**
 * Whether a fact can answer a part's detail: it states the detail kind the
 * part asks for and, for a detail question, names the part's event, so the
 * internship dates never answer when the document viewer was deployed.
 */
function factFitsClause(fact: Fact, terms: string) {
  return (
    !unrecordedDetail(terms, [fact.id]) &&
    !namesUnsupportedMeasure(terms, [fact.id]) &&
    (!asksDetail(terms) || namesEvent(terms, [fact.id]))
  );
}

const allTopics = Object.values(sources).flatMap(({ topics }) => topics);

/**
 * The subject each part is about. A part that names a topic is about that
 * topic alone, so a date from one topic never answers another's part. A part
 * that names none ("and when was that?", "Where", "which courses …") borrows
 * the previous part's subject, the first part the turn it refers back to, or,
 * failing that, the next part that names a topic ("When and where did …").
 */
function clauseScopes(clauses: readonly string[], subject?: string) {
  const terms = clauses.map(normalize);
  const named = terms.map((clause) => matchingLength(clause, allTopics) > 0);
  const scopes: string[] = [];
  terms.forEach((clause, index) => {
    if (named[index]) return scopes.push(clause);
    const borrowed =
      scopes[index - 1] ??
      subject ??
      terms.find((_, later) => later > index && named[later]);
    scopes.push(borrowed ? clause + ' ' + borrowed : clause);
  });
  return scopes;
}

/**
 * A selected fact that answers no part by its own wording may still stand for
 * one part that names its project and has no other evidence, unless the part
 * asks for a detail the fact does not record ("…and when did he take over
 * Jenkins?"). It never fills a second part, so an on-topic fact cannot hide an
 * unanswered request.
 */
function fillClausesByTopic(
  matches: readonly Fact[],
  parts: readonly ReviewedCompoundClause[],
  covered: Set<string>[],
  topicIds: ReadonlySet<string>,
) {
  for (const fact of matches) {
    if (topicIds.has(fact.id) || covered.some((ids) => ids.has(fact.id)))
      continue;
    const index = parts.findIndex(
      ({ question: clause }, at) =>
        !covered[at].size &&
        matchingLength(normalize(clause), sources[fact.sourceId].topics) &&
        factFitsClause(fact, normalize(clause)),
    );
    if (index >= 0) covered[index].add(fact.id);
  }
}

/**
 * Whether one question asks a measure none of the matched facts states. With
 * no matched fact there is nothing to call partial: the result stays unknown.
 */
function asksUnstatedMeasure(question: string, matches: readonly Fact[]) {
  if (!matches.length) return false;
  return namesUnsupportedMeasure(
    normalize(question),
    matches.map(({ id }) => id),
  );
}

export async function askModel(
  select: SelectFacts,
  question: string,
  locale: Locale,
  candidates: Fact[],
  signal: AbortSignal,
  history?: readonly ChatTurn[],
  compound?: readonly ReviewedCompoundClause[],
  focusIds: readonly string[] = [],
) {
  if (compound) {
    const pending = compound.filter(needsCompoundSelection);
    const decision = verifiedDecision(
      await select(
        pending.map(({ question }) => question).join(' '),
        locale,
        candidates,
        signal,
        history,
      ),
      candidates,
      false,
    );
    if (!decision) return null;
    // An empty selection still leaves the reviewed clauses; the combined
    // answer marks the unselected clauses as missing.
    const combined = combineReviewedClauses(
      compound.map((part) => {
        if (!needsCompoundSelection(part)) return part.reviewed;
        const covered = decision.matches.filter(({ id }) =>
          part.modelIds.includes(id),
        );
        return {
          ids: covered.map(({ id }) => id),
          ...(covered.length && covered.every(({ partial }) => partial)
            ? { partial: true as const }
            : {}),
        };
      }),
    );
    if (!combined)
      return documentAnswer([], 'unknown', 'local', locale, corpusVersion);
    const missing =
      combined.missing ??
      (decision.status === 'partial' ? 'additional-question' : undefined);
    const matches = combined.ids.flatMap((id) =>
      facts.filter((fact) => fact.id === id),
    );
    return documentAnswer(
      matches,
      missing || matches.some(({ partial }) => partial) ? 'partial' : 'answer',
      'local',
      locale,
      corpusVersion,
      missing,
    );
  }
  const projectContext = projectFollowUp(normalize(question), history ?? []);
  const focus = projectContext?.focus;
  const selectionHistory = projectContext?.overview
    ? [projectContext.overview]
    : history;
  const decision = verifiedDecision(
    await select(
      question,
      locale,
      candidates,
      signal,
      selectionHistory,
      ...(focus ? ([focus.label] as const) : []),
    ),
    candidates,
    Boolean(focus),
  );
  if (!decision) return null;
  const { status } = decision;
  let { matches } = decision;
  // A back-reference ("it", "sie") leans on the subject the previous turn
  // presented: a selected fact of another subject never answers it.
  const turn = resolveTurn(history ?? [], question, focusIds);
  if (turn.kind === 'same' && turn.claimIds.length && matches.length) {
    const carried = facts.filter(({ id }) => turn.claimIds.includes(id));
    const onSubject = matches.filter(
      (fact) =>
        isTopicCandidate(fact) || staysOnSubject(question, fact, carried),
    );
    if (!onSubject.length)
      return documentAnswer([], 'unknown', 'local', locale, corpusVersion);
    matches = onSubject;
  }
  if (status === 'clarify' && focus)
    return {
      ...documentAnswer([], 'unknown', 'local', locale, corpusVersion),
      clarifyProject: focus.id,
    };
  if (status === 'clarify') return null;
  // A chosen topic becomes its reviewed facts; the clause checks below still
  // apply, so a topic never hides an unanswered part of the question.
  let topicIds = new Set<string>();
  let topicPartial = false;
  if (matches.some(isTopicCandidate)) {
    const expanded = topicExpansion(matches);
    matches = expanded.facts;
    topicIds = expanded.topicIds;
    topicPartial = Boolean(expanded.partial);
  }
  const clauses = questionClauses(question);
  let additionalUnanswered = false;
  if (matches.length && clauses.length > 1) {
    const terms = normalize(question);
    const subject = referencedSubject(question, history ?? [], focusIds);
    const scope = subject ? terms + ' ' + subject : terms;
    const parts = reviewedCompoundClauses(clauses, scope);
    const scopes = clauseScopes(
      parts.map(({ question: clause }) => clause),
      subject,
    );
    const covered = parts.map(
      ({ question: clause, modelIds }, index) =>
        new Set([
          ...prepareExactQuestion(
            clause,
            locale,
            history,
            true,
            focusIds,
          ).fallback.claims.map(({ id }) => id),
          ...modelIds,
          ...matches
            .filter((fact) => factAnswersClause(fact, clause, scopes[index]))
            .map(({ id }) => id),
        ]),
    );
    fillClausesByTopic(matches, parts, covered, topicIds);
    matches = matches.filter(
      ({ id }) => topicIds.has(id) || covered.some((ids) => ids.has(id)),
    );
    if (!matches.length)
      return documentAnswer([], 'unknown', 'local', locale, corpusVersion);
    let open = covered.filter(
      (ids) => !matches.some(({ id, partial }) => ids.has(id) && !partial),
    ).length;
    // A topic the selector chose answers one clause no reviewed route covers.
    if (
      topicIds.size &&
      !covered.some((ids) => [...topicIds].some((id) => ids.has(id)))
    )
      open--;
    additionalUnanswered = open > 0;
  }
  if (clauses.length <= 1)
    matches = retainEvidence(question, matches, topicIds);
  if (
    clauses.length <= 1 &&
    matches.length > 0 &&
    namesOnlyLookalike(
      question,
      matches.map(({ id }) => id),
    )
  )
    return documentAnswer([], 'unknown', 'local', locale, corpusVersion);
  return documentAnswer(
    matches,
    additionalUnanswered ||
      topicPartial ||
      matches.some((fact) => fact.partial) ||
      (clauses.length <= 1 &&
        matches.length > 0 &&
        (asksUnstatedMeasure(question, matches) ||
          !coversRequest(
            question,
            matches.map(({ id }) => id),
            status === 'partial',
            topicIds.size > 0,
          ))) ||
      (status === 'partial' && clauses.length > 1)
      ? 'partial'
      : status === 'unknown'
        ? 'unknown'
        : 'answer',
    'local',
    locale,
    corpusVersion,
    additionalUnanswered ? 'additional-question' : undefined,
  );
}
