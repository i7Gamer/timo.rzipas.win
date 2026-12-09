import { describe, expect, it } from 'vitest';
import { askModel } from '../../../services/ask/selection';
import { facts } from './catalog';
import { coversRequest, namesOnlyLookalike } from './evidence-rule';
import { sameWord } from './requested-attribute';

const byId = (ids: readonly string[]) =>
  ids.map((id) => facts.find((fact) => fact.id === id)!);

const MAINTAINED = ['abacus-workflow', 'stadler-vpn', 'spotify-python'];

/** Questions whose qualifier no selected fact records, with an unseen paraphrase each. */
const undocumented = [
  ['Does Tutto have multiplayer modes for schools?', ['tutto-modes'], 'en'],
  [
    'Are there Tutto multiplayer modes designed for classrooms?',
    ['tutto-modes'],
    'en',
  ],
  ['Hat Tutto Mehrspielermodi für Schulen?', ['tutto-modes'], 'de'],
  [
    'Gibt es bei Tutto Mehrspielermodi für Schulklassen?',
    ['tutto-modes'],
    'de',
  ],
  ['Can Timo maintain systems built with Rust?', MAINTAINED, 'en'],
  ['Could Timo support a codebase written in Rust?', MAINTAINED, 'en'],
  ['Kann Timo Systeme warten, die mit Rust gebaut sind?', MAINTAINED, 'de'],
  ['Kann Timo eine in Rust geschriebene Codebasis betreuen?', MAINTAINED, 'de'],
] as const;

/** A question word that only appears inside another word records nothing: unknown. */
const lookalike = [
  [
    'Bei welchem Cloud-Anbieter läuft Timos MySpeed-Installation?',
    ['myspeed-targets'],
    'de',
  ],
  [
    'Which cloud provider hosts Timo’s MySpeed installation?',
    ['myspeed-targets'],
    'en',
  ],
  [
    'Auf welcher Cloud-Plattform betreibt Timo seine MySpeed-Instanz?',
    ['myspeed-targets'],
    'de',
  ],
] as const;

/** The same questions without the undocumented qualifier stay complete. */
const documented = [
  ['Does Tutto have multiplayer modes?', ['tutto-modes']],
  ['Hat Tutto Mehrspielermodi?', ['tutto-modes']],
  ['Can Timo maintain systems built with Python?', MAINTAINED],
  ['Kann Timo Systeme warten, die mit Python gebaut sind?', MAINTAINED],
] as const;

describe('undocumented qualifiers', () => {
  it.each(undocumented)('%s is not complete', (question, ids) => {
    expect(coversRequest(question, ids)).toBe(false);
  });

  it.each(documented)('%s stays complete', (question, ids) => {
    expect(coversRequest(question, ids)).toBe(true);
  });

  it.each(undocumented)(
    'keeps the supported part of "%s" as partial',
    async (question, ids, locale) => {
      const result = await askModel(
        async () => ({ status: 'answer', slots: ids.map((_, i) => i + 1) }),
        question,
        locale,
        byId(ids),
        new AbortController().signal,
      );
      expect(result).toMatchObject({ status: 'partial' });
      expect(result?.claims.length).toBeGreaterThan(0);
    },
  );
});

/** A German compound that extends the asked word is the same word; only a name is another one. */
const compounds = [
  [
    'Wenn ein Coding-Agent für Hearthcoil fertig meldet, zählt das im Supervisor schon als bestandener Test?',
    ['hearthcoil-supervisor-verification'],
  ],
  [
    'Gilt es im Supervisor schon als bestanden, wenn der Agent fertig meldet?',
    ['hearthcoil-supervisor-verification'],
  ],
  ['In welchen Sommern war das?', ['early-stadler']],
  ['In welchem Sommer war das?', ['early-stadler']],
] as const;

describe('compounds of the asked word', () => {
  it.each(compounds)('%s is not a lookalike', (question, ids) => {
    expect(namesOnlyLookalike(question, ids)).toBe(false);
  });
});

describe('lookalike-only words', () => {
  it.each(lookalike)('%s is not complete', (question, ids) => {
    expect(coversRequest(question, ids)).toBe(false);
  });

  it.each(lookalike)(
    'abstains for "%s" instead of answering from the lookalike',
    async (question, ids, locale) => {
      const result = await askModel(
        async () => ({ status: 'answer', slots: ids.map((_, i) => i + 1) }),
        question,
        locale,
        byId(ids),
        new AbortController().signal,
      );
      expect(result).toMatchObject({ status: 'unknown', claims: [] });
    },
  );
});

describe('sameWord', () => {
  it('does not equate a word with a longer compound that merely begins with it', () => {
    expect(sameWord('cloud', 'cloudflare')).toBe(false);
    expect(sameWord('server', 'serverfarm')).toBe(false);
  });

  it('still equates inflections and derivations', () => {
    expect(sameWord('sortieren', 'sortierung')).toBe(true);
    expect(sameWord('hosted', 'hostet')).toBe(true);
    expect(sameWord('cloud', 'cloud')).toBe(true);
    expect(sameWord('klassenwebiste', 'klasse')).toBe(true);
  });
});
