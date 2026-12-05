import { describe, expect, it } from 'vitest';
import { namesUnboundProvider } from './provider-role';

describe('namesUnboundProvider', () => {
  it.each([
    ['Is Discogs the genre provider?', ['spotify-enrichment'], true],
    ['Is Last.fm the genre provider?', ['spotify-enrichment'], false],
    ['Does Spotify Connect provide the genres?', ['spotify-enrichment'], true],
    ['Is React the speed test provider?', ['myspeed-stack'], true],
    ['Is iperf3 the speed test provider?', ['myspeed-targets'], false],
    ['Does React provide the frontend?', ['myspeed-stack'], false],
    ['Does React provide the backend?', ['myspeed-stack'], true],
    [
      'Which database does MySpeed use, provided by MySQL?',
      ['myspeed-stack'],
      false,
    ],
    ['Who provides the genres?', ['spotify-enrichment'], false],
    ['Is Discogs used?', ['spotify-enrichment'], false],
    ['Does Discogs provide anything?', ['spotify-enrichment'], false],
    ['Does Timo provide the genres?', ['spotify-enrichment'], false],
    ['Is React the speed test provider?', ['unknown-id'], true],
    [
      'Is Spotify the genre provider for SpotifyTracker?',
      ['spotify-enrichment'],
      true,
    ],
    ['Is spotify connect the genre provider?', ['spotify-enrichment'], true],
    ['Is discogs the genre provider?', ['spotify-enrichment'], true],
    [
      'Does it get the genres from last.fm and discogs?',
      ['spotify-enrichment'],
      true,
    ],
    [
      'Does it get the genres from discogs and last.fm?',
      ['spotify-enrichment'],
      true,
    ],
    [
      'Does it get the genres from Spotify Connect and discogs?',
      ['spotify-enrichment'],
      true,
    ],
    ['Does it get the genres through discogs?', ['spotify-enrichment'], true],
    ['Bezieht es die Genres über discogs?', ['spotify-enrichment'], true],
    [
      'Bezieht es die Genres von last.fm und discogs?',
      ['spotify-enrichment'],
      true,
    ],
    ['Does it get the genres from last.fm?', ['spotify-enrichment'], false],
    [
      'Does it get the genres from last.fm and actually more?',
      ['spotify-enrichment'],
      false,
    ],
    [
      'Does it get the genres from last.fm, and really often?',
      ['spotify-enrichment'],
      false,
    ],
    [
      'Does last.fm really and actually provide the genres?',
      ['spotify-enrichment'],
      false,
    ],
    ['is last.fm the genre provider?', ['spotify-enrichment'], false],
    [
      'Does React provide both the frontend and the backend?',
      ['myspeed-stack'],
      true,
    ],
    [
      'Does React provide the frontend and Express the backend?',
      ['myspeed-stack'],
      false,
    ],
    [
      'Does React provide the frontend and the backend?',
      ['myspeed-stack'],
      true,
    ],
    [
      'Liefert React sowohl das Frontend als auch das Backend?',
      ['myspeed-stack'],
      true,
    ],
    [
      'Does Express provide the backend and React the frontend?',
      ['myspeed-stack'],
      false,
    ],
    [
      'Does Express provide the frontend and React the backend?',
      ['myspeed-stack'],
      true,
    ],
    [
      'Do Last.fm and Discogs provide the genres?',
      ['spotify-enrichment'],
      true,
    ],
    [
      'Does SpotifyTracker get genres from Discogs?',
      ['spotify-enrichment'],
      true,
    ],
    [
      'Does SpotifyTracker get genres from Last.fm?',
      ['spotify-enrichment'],
      false,
    ],
    ['Where do the genres come from?', ['spotify-enrichment'], false],
    [
      'Bezieht SpotifyTracker Genres von Discogs?',
      ['spotify-enrichment'],
      true,
    ],
    ['Does Last.fm actually provide genres?', ['spotify-enrichment'], false],
    ['Is discogs the genre provider?', ['spotify-enrichment'], true],
    ['Does it get the genres from discogs?', ['spotify-enrichment'], true],
    ['Does Express provide the backend?', ['myspeed-stack'], false],
  ])('"%s" with %j -> %s', (question, ids, expected) => {
    expect(namesUnboundProvider(question, ids)).toBe(expected);
  });
});
