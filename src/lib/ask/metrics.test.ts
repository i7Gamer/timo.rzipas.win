import { describe, expect, it } from 'vitest';
import { normalize } from './catalog';
import { METRICS, METRIC_IDS, askedMetrics, textMetrics } from './metrics';

const asked = (question: string) => askedMetrics(normalize(question));

describe('askedMetrics', () => {
  it.each([
    ['How many active players does Hearthcoil have?', ['active-users']],
    ['Wie viele aktive Spieler hat Hearthcoil?', ['active-users']],
    ['Wie viele Spieler haben Hearthcoil gekauft?', ['purchases']],
    ['How many copies of Hearthcoil were sold?', ['purchases']],
    ['How many tests failed on the Tutto server?', ['tests-failed']],
    ['Wie viele Tests sind fehlgeschlagen?', ['tests-failed']],
    ['How many compatibility tests passed?', ['tests-passed']],
    ['Wie viele Tests wurden bestanden?', ['tests-passed']],
    ['How many players can play Hearthcoil together?', ['local-capacity']],
    ['Wie viele Spieler können Hearthcoil spielen?', ['local-capacity']],
    ['Wie viele Spieler gleichzeitig?', ['local-capacity']],
    ['From how many angles did he film it?', ['camera-angles']],
    ['How many repeat plays survive?', ['repeat-plays']],
    ['How many tests did not pass?', ['tests-failed']],
    ['Wie viele Tests hat der Server nicht bestanden?', ['tests-failed']],
    ['How many tests did not fail?', ['tests-passed']],
    ['How many tests never passed?', ['tests-failed']],
    ['How many tests passed?', ['tests-passed']],
    ['How many online players can play it together?', ['online-capacity']],
    ['Wie viele Spieler können online zusammen spielen?', ['online-capacity']],
    ['How many players can play on the couch?', ['local-capacity']],
    ['How many players on one screen at once?', ['local-capacity']],
    [
      'How many online and couch players?',
      ['local-capacity', 'online-capacity'],
    ],
    // The counted noun decides: network and online refine a player count only
    [
      'How many integration tests passed for Tutto’s network protocol?',
      ['tests-passed'],
    ],
    [
      'Wie viele Integrationstests hat das Netzwerkprotokoll bestanden?',
      ['tests-passed'],
    ],
    ['How many tests pass over the network?', ['tests-passed']],
    [
      'How many online players does the network protocol allow?',
      ['online-capacity'],
    ],
    [
      'How many tests passed or were skipped?',
      ['tests-passed', 'tests-skipped'],
    ],
    [
      'Wie viele Tests wurden bestanden oder übersprungen?',
      ['tests-passed', 'tests-skipped'],
    ],
    ['How many tests were skipped?', ['tests-skipped']],
    [
      'How many players can play against one another?',
      ['local-capacity', 'competitive-play'],
    ],
    [
      'Wie viele Spieler können gegeneinander spielen?',
      ['local-capacity', 'competitive-play'],
    ],
    ['How many players fit in a competitive match?', ['competitive-play']],
    ['How many cats does Timo have?', []],
    ['How many projects does the CV list?', []],
  ])('"%s" asks %j', (question, metrics) => {
    expect(asked(question)).toEqual(metrics);
  });
});

describe('textMetrics', () => {
  it('names the relations a text states', () => {
    expect(textMetrics('Seven tests passed and 2 failed')).toEqual(
      expect.arrayContaining(['tests-passed', 'tests-failed']),
    );
    expect(textMetrics('Timo has three cats')).toEqual([]);
  });

  it('keeps a network cue off a counted test', () => {
    const text = 'seven tests passed over the network';
    expect(textMetrics(text)).toContain('online-capacity');
    expect(textMetrics(text, 'tests')).toEqual(['tests-passed']);
    expect(textMetrics('four players play online', 'players')).toContain(
      'online-capacity',
    );
  });
});

describe('the closed set of metrics', () => {
  it('lists every metric once, with a cue regex and a plain flag', () => {
    expect(new Set(METRIC_IDS).size).toBe(METRIC_IDS.length);
    for (const id of METRIC_IDS) {
      expect(METRICS[id].cues).toBeInstanceOf(RegExp);
      expect(typeof METRICS[id].plain).toBe('boolean');
    }
  });
});
