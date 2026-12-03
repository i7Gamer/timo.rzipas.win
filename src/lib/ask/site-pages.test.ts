// The frontend mode is read from the built site's own pages, never from an
// API response: a page without the Ask panel is "off" even if the API answers.
import { describe, expect, it, vi } from 'vitest';
import {
  FRONTEND_OFF,
  askModeOf,
  observeFrontend,
} from '../../../tests/ask/site-pages.ts';

const PANEL = (attributes: string) =>
  `<html><body><main></main><details class="ask-details" ${attributes}></details></body></html>`;
const ORIGIN = 'https://site.example';

describe('askModeOf', () => {
  it.each([
    ['data-ask-work data-mode="model" data-version="x"', 'model'],
    ['data-mode="local" data-ask-work', 'local'],
    ["data-ask-work data-mode='index'", 'index'],
  ])('reads the mode of the panel in %s', (attributes, mode) => {
    expect(askModeOf(PANEL(attributes))).toBe(mode);
  });

  it('is off when the page has no Ask panel', () => {
    expect(askModeOf('<html><body><p>hi</p></body></html>')).toBe(FRONTEND_OFF);
  });

  it('ignores a data-mode on an unrelated element', () => {
    expect(askModeOf('<section data-mode="model"></section><p>hi</p>')).toBe(
      FRONTEND_OFF,
    );
  });

  it('is unreadable when the panel names no mode', () => {
    expect(askModeOf(PANEL('data-ask-work'))).toBeNull();
  });
});

describe('observeFrontend', () => {
  const page = (mode: string) => ({
    status: 200,
    headers: {},
    text: PANEL(`data-ask-work data-mode="${mode}"`),
  });

  it('fetches the page of each locale from the origin it was given', async () => {
    const get = vi.fn(async ({ acceptLanguage }: { acceptLanguage: string }) =>
      page(acceptLanguage === 'de' ? 'index' : 'model'),
    );
    const seen = await observeFrontend({ origin: ORIGIN, get });
    expect(seen).toEqual({ en: 'model', de: 'index' });
    const calls = get.mock.calls as unknown as [
      { origin: string; path: string; acceptLanguage: string },
    ][];
    expect(calls.map(([call]) => call.acceptLanguage)).toEqual(['en', 'de']);
    expect(calls.every(([call]) => call.origin === ORIGIN)).toBe(true);
    expect(calls.every(([call]) => call.path === '/')).toBe(true);
  });

  it('records an Ask-off page as off', async () => {
    const seen = await observeFrontend({
      origin: ORIGIN,
      get: async () => ({ status: 200, headers: {}, text: '<html></html>' }),
    });
    expect(seen).toEqual({ en: FRONTEND_OFF, de: FRONTEND_OFF });
  });

  it('records an unreachable or non-200 page as not observed', async () => {
    const seen = await observeFrontend({
      origin: ORIGIN,
      get: async ({ acceptLanguage }) => {
        if (acceptLanguage === 'de') throw new Error('ECONNREFUSED');
        return { status: 503, headers: {}, text: '' };
      },
    });
    expect(seen).toEqual({ en: null, de: null });
  });
});
