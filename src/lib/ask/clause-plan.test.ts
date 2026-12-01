import { describe, expect, it, vi } from 'vitest';
import {
  askModel,
  prepareQuestion,
  type SelectFacts,
} from '../../../services/ask/selection.ts';
import type { Locale } from '../../i18n';
import { facts, normalize } from './catalog';
import { planQuestion, canonicalSubjects } from './clause-plan';
import { questionLocale } from './conversation';
import { cvDownloadRequest } from './cv-download';
import { namesUnsupportedMeasure } from './requested-attribute';
import { questionClauses, reviewedCompoundClauses } from './reviewed-questions';

const SIGNAL_MS = 1_000;
const COMPARE = 'spotify-compare-performance';
const WEBSITE = 'portfolio-website-architecture';
const SPOKEN = 'portfolio-spoken-languages';
const MISSING = 'additional-question';
const fact = (id: string) => facts.find((entry) => entry.id === id)!;

async function ask(
  question: string,
  locale: Locale,
  ids: readonly string[],
  status: 'answer' | 'partial' = 'answer',
) {
  const select: SelectFacts = vi.fn(async () => ({
    status,
    slots: ids.map((_, index) => index + 1),
  }));
  return askModel(
    select,
    question,
    locale,
    ids.map(fact),
    AbortSignal.timeout(SIGNAL_MS),
  );
}

const gapIds = (result: Awaited<ReturnType<typeof ask>>) =>
  result?.claims.map(({ id }) => id);

// A measure (how often, how many times) is a requested relation: the matched
// subject only supports it when its fact states the same measure.
const unsupportedMeasure = [
  [
    'Did the SpotifyTracker Compare view benchmark run ten times?',
    'en',
    COMPARE,
  ],
  [
    'Was the SpotifyTracker Compare view benchmark run 10 times?',
    'en',
    COMPARE,
  ],
  [
    'Did the SpotifyTracker Compare view benchmark run three times?',
    'en',
    COMPARE,
  ],
  [
    'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht zehnmal ausgeführt?',
    'de',
    COMPARE,
  ],
  [
    'Lief der Benchmark der SpotifyTracker-Vergleichsansicht 10 Mal?',
    'de',
    COMPARE,
  ],
  [
    'Wurde der Benchmark der SpotifyTracker-Vergleichsansicht dreimal wiederholt?',
    'de',
    COMPARE,
  ],
  [
    'Does the hosting stack of this website run nightly backups?',
    'en',
    WEBSITE,
  ],
  ['Does this website back up every night?', 'en', WEBSITE],
  ['Are the hosting backups of this website made daily?', 'en', WEBSITE],
  [
    'Erstellt der Hosting-Stack dieser Website nächtliche Backups?',
    'de',
    WEBSITE,
  ],
  [
    'Sichert der Hosting-Stack dieser Website jede Nacht Backups?',
    'de',
    WEBSITE,
  ],
  ['Läuft das Hosting dieser Website mit täglichen Backups?', 'de', WEBSITE],
] as const;

describe('a requested measure needs a fact that states it', () => {
  it.each(unsupportedMeasure)(
    'no instant answer for %s',
    (question, locale) => {
      expect(prepareQuestion(question, locale).fallback.status).not.toBe(
        'answer',
      );
    },
  );

  it.each(unsupportedMeasure)(
    'a selected fact stays partial for %s',
    async (question, locale, id) => {
      const result = await ask(question, locale, [id]);
      expect(result?.status).toBe('partial');
    },
  );

  it.each([
    [
      'Why did the SpotifyTracker Compare view get faster, and did the benchmark run ten times?',
      'en',
    ],
    [
      'Warum wurde die SpotifyTracker-Vergleichsansicht schneller, und lief der Benchmark zehnmal?',
      'de',
    ],
  ] as const)('keeps the supported clause: %s', async (question, locale) => {
    const result = await ask(question, locale, [COMPARE]);
    expect(result?.status).toBe('partial');
    expect(result?.missing).toBe(MISSING);
    expect(gapIds(result)).toEqual([COMPARE]);
  });

  it.each([
    ['did he playtest hearthcoil weekly', ['hearthcoil-playtest']],
    ['testet er hearthcoil woechentlich', ['hearthcoil-playtest']],
    ['did the same play appear twice', ['spotify-reconciliation-example']],
    [
      'tauchte dieselbe wiedergabe zweimal auf',
      ['spotify-reconciliation-example'],
    ],
    ['is this website hosted on his own hardware', [WEBSITE]],
    // "once" as a condition, and "what can the user do", are not a count of runs.
    [
      'once an abacus document is on the pending list what can the user do to get it saved',
      ['abacus-missing-data'],
    ],
    [
      'wenn ein abacus dokument einmal auf der warteliste steht was kann der nutzer tun damit es gespeichert wird',
      ['abacus-missing-data'],
    ],
    [
      'what can the user do once the document is pending',
      ['abacus-missing-data'],
    ],
    ['how can he get it saved once it is pending', ['abacus-missing-data']],
    [
      'what does the user do once the document is pending',
      ['abacus-missing-data'],
    ],
  ])('does not flag a stated or absent measure: %s', (terms, ids) => {
    expect(namesUnsupportedMeasure(normalize(terms), ids)).toBe(false);
  });

  it.each([
    ['did he playtest hearthcoil every day', ['hearthcoil-playtest']],
    ['did he playtest hearthcoil ten times', ['hearthcoil-playtest']],
    ['testete er hearthcoil taeglich', ['hearthcoil-playtest']],
    ['werden backups jede nacht erstellt', [WEBSITE]],
    ['are backups hourly', [WEBSITE]],
    // Negative controls: a real count stays a gap, also next to an action word.
    ['did he playtest hearthcoil once', ['hearthcoil-playtest']],
    ['are backups made once a week', ['abacus-missing-data']],
    ['testete er hearthcoil einmal', ['hearthcoil-playtest']],
    ['did he run the backup ten times', ['abacus-missing-data']],
    ['what can the user do about nightly backups', ['abacus-missing-data']],
  ])('flags an unstated measure: %s', (terms, ids) => {
    expect(namesUnsupportedMeasure(normalize(terms), ids)).toBe(true);
  });

  it('keeps the yes/no gaps of earlier reviews', async () => {
    const result = await ask(
      'Does the SpotifyTracker Compare view benchmark run on an iPhone?',
      'en',
      [COMPARE],
      'partial',
    );
    expect(result?.status).toBe('partial');
  });
});

// The subject of a clause is an ID: aliases collapse before "this/it/das".
const abacusPairs = [
  ['What does Timo do at Abacus? Did he write automated tests for it?', 'en'],
  [
    'Which ERP workflow does Timo handle, and did he write automated tests for it?',
    'en',
  ],
  [
    'What does Timo do in the ERP? Did he write automated tests for this?',
    'en',
  ],
  [
    'Welchen Beleg-Workflow betreut Timo, und hat er dafür automatisierte Tests geschrieben?',
    'de',
  ],
  [
    'Was macht Timo im ERP? Hat er dazu automatisierte Tests geschrieben?',
    'de',
  ],
  [
    'Was macht Timo bei Abacus? Hat er das mit automatisierten Tests abgesichert?',
    'de',
  ],
] as const;

describe('aliases collapse to one subject ID', () => {
  it.each([
    ['What does he do for the ERP at Abacus?', ['abacus']],
    ['Welchen Beleg-Workflow betreut er?', ['abacus']],
    ['Was macht er im ERP?', ['abacus']],
    ['What did Timo build for Coilwatch?', ['coilwatch']],
    ['Tell me about Tutto and Hearthcoil', ['tutto', 'hearthcoil']],
    ['What is the weather like?', []],
  ])('%s', (question, subjects) => {
    expect(canonicalSubjects(normalize(question)).sort()).toEqual(
      [...subjects].sort(),
    );
  });

  it.each(abacusPairs)('credits workflow and tests: %s', (question, locale) => {
    const credited = reviewedCompoundClauses(
      questionClauses(question),
      normalize(question),
    ).flatMap(({ reviewed, modelIds }) => [...reviewed.ids, ...modelIds]);
    expect(credited).toContain('abacus-tests');
    // Either answered instantly or handed to the model with both facts.
    const prepared = prepareQuestion(question, locale);
    if (prepared.fallback.status === 'unknown')
      expect(prepared.candidates.map(({ id }) => id)).toEqual(
        expect.arrayContaining(['abacus-workflow', 'abacus-tests']),
      );
  });

  it.each([
    [
      'What did Timo build for Coilwatch? What does he do at Abacus? Did he write automated tests for this?',
      'en',
    ],
    [
      'Was hat Timo für Coilwatch gebaut? Was macht er bei Abacus? Hat er dafür automatisierte Tests geschrieben?',
      'de',
    ],
    [
      'Was hat Timo für Coilwatch gebaut? Was macht er bei Abacus? Hat er das getestet?',
      'de',
    ],
  ] as const)(
    'a Coilwatch fact never fills the Abacus clause: %s',
    async (question, locale) => {
      const clauses = questionClauses(question);
      const parts = reviewedCompoundClauses(clauses, normalize(question));
      const last = parts.at(-1)!;
      expect([...last.reviewed.ids, ...last.modelIds]).not.toContain(
        'coilwatch-push-notifications',
      );
      const result = await ask(
        question,
        locale,
        ['coilwatch-push-notifications', 'abacus-workflow', 'abacus-tests'],
        'answer',
      );
      expect(gapIds(result)).toContain('abacus-tests');
    },
  );

  it.each([
    'What does Timo do at Abacus? Was CARINI a team project? Did he write automated tests for it?',
    'Was macht Timo bei Abacus? War CARINI ein Teamprojekt? Hat er dafür automatisierte Tests geschrieben?',
    'Was macht Timo bei Abacus? War CARINI ein Teamprojekt? Hat er das mit Tests abgesichert?',
  ])('never borrows past a switch: %s', (question) => {
    const [, , last] = reviewedCompoundClauses(
      questionClauses(question),
      normalize(question),
    );
    expect([...last.reviewed.ids, ...last.modelIds]).not.toContain(
      'abacus-tests',
    );
  });
});

describe('a document request is its own action', () => {
  it.each([
    ['Where can I download your German CV?', ['de']],
    ['How do I download the English CV?', ['en']],
    ['Where can I get both CVs as PDF?', ['en', 'de']],
    ['Where can I find the English CV as a PDF?', ['en']],
    ['How can I download the CV in German?', ['de']],
    ['Wo kann ich deinen englischen Lebenslauf herunterladen?', ['en']],
    ['Wie lade ich den deutschen Lebenslauf herunter?', ['de']],
    ['Wo lade ich beide Lebensläufe herunter?', ['en', 'de']],
    ['Wie kann ich den Lebenslauf auf Deutsch runterladen?', ['de']],
    ['Wo finde ich den Lebenslauf als PDF auf Englisch?', ['en']],
    ['Download the German CV', ['de']],
    ['Gib mir den englischen Lebenslauf als PDF', ['en']],
  ] as const)('%s', (question, files) => {
    expect(cvDownloadRequest(question)).toEqual(files);
    const plan = planQuestion(question, 'en');
    expect(plan.action).toBe('document');
    expect(plan.documents).toEqual(files);
  });

  it('keeps the document language apart from the reply language', () => {
    const plan = planQuestion(
      'Wo kann ich den englischen Lebenslauf herunterladen?',
      'en',
    );
    expect(plan.replyLocale).toBe('de');
    expect(plan.documents).toEqual(['en']);
  });

  it.each([
    'Does Timo speak German?',
    'Spricht Timo Deutsch?',
    'Which languages are listed on the CV?',
    'What does the German CV say about education?',
    'Where did Timo study according to his CV?',
    'Wo hat Timo laut Lebenslauf studiert?',
    'Tell me about Timo’s CV',
    'Was steht im englischen Lebenslauf?',
    'Wie gut ist Timos Deutsch?',
    'Where did Timo study?',
    'Wo hat Timo studiert?',
  ])('answers from content, not a file: %s', (question) => {
    expect(cvDownloadRequest(question)).toBeNull();
    expect(planQuestion(question, 'en').action).toBe('fact');
  });
});

describe('language proficiency is answered from the reviewed facts', () => {
  it.each([
    ['Does Timo speak German?', 'en'],
    ['How well does Timo speak German?', 'en'],
    ['Is Timo’s English fluent?', 'en'],
    ['How good is his English?', 'en'],
    ['Is German Timo’s native language?', 'en'],
    ['Spricht Timo Deutsch?', 'de'],
    ['Spricht Timo Englisch?', 'de'],
    ['Wie gut ist Timos Englisch?', 'de'],
    ['Wie gut spricht Timo Englisch?', 'de'],
    ['Ist Deutsch Timos Muttersprache?', 'de'],
  ] as const)('%s', (question, locale) => {
    const { fallback } = prepareQuestion(question, locale);
    expect(fallback.status).toBe('answer');
    expect(fallback.claims.map(({ id }) => id)).toEqual([SPOKEN]);
  });

  it('keeps a language question about a person other than Timo out of the route', () => {
    expect(
      prepareQuestion('Does the website support German?', 'en').fallback.claims,
    ).not.toEqual([expect.objectContaining({ id: SPOKEN })]);
  });
});

describe('clear German on the English page is German', () => {
  it.each([
    'Bietet Tutto einen Online-Modus?',
    'Unterstützt Tutto einen Online-Modus?',
    'Enthält Hearthcoil einen Mehrspielermodus?',
    'Gibt es für Abacus automatisierte Tests?',
    'Welche Technik nutzt Tutto für den Online-Modus?',
    'Betreibt Timo ein Homelab?',
    'Wo kann ich deinen Lebenslauf herunterladen?',
    'Und der Dev-Server?',
  ])('%s', (question) => {
    expect(questionLocale(question, 'en')).toBe('de');
    expect(questionLocale(question, 'de')).toBe('de');
    expect(planQuestion(question, 'en').replyLocale).toBe('de');
  });

  it.each([
    ['Pitch', 'en'],
    ['Pitch', 'de'],
    ['Tutto', 'en'],
    ['Tutto', 'de'],
    ['Hearthcoil', 'en'],
    ['Abacus', 'de'],
    ['Coilwatch?', 'en'],
    ['OK', 'de'],
  ] as const)('neutral %s keeps the %s context', (question, locale) => {
    expect(questionLocale(question, locale)).toBe(locale);
  });

  it.each([
    'Does Tutto have an online mode?',
    'Does Tutto offer an online mode?',
    'Is the online mode of Tutto built with WebSockets?',
    'Where can I download your CV?',
  ])('English %s stays English', (question) => {
    expect(questionLocale(question, 'de')).toBe('en');
    expect(planQuestion(question, 'de').replyLocale).toBe('en');
  });
});
