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
    ['is last.fm the genre provider?', ['spotify-enrichment'], false],
    [
      'Does React provide both the frontend and the backend?',
      ['myspeed-stack'],
      true,
    ],
    [
      'Does React provide the frontend and Express the backend?',
      ['myspeed-stack'],
      true,
    ],
    ['Does Express provide the backend?', ['myspeed-stack'], false],
  ])('"%s" with %j -> %s', (question, ids, expected) => {
    expect(namesUnboundProvider(question, ids)).toBe(expected);
  });
});
