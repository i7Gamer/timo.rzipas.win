// The frontend mode of the built site, read from its own pages: the data-mode
// of the Ask panel on `/` in each locale. An API response says nothing about
// whether a visitor can see the panel, so it is never used for this.
import {
  browserIdentity,
  browserRequest,
  type BrowserResponse,
} from './transport.ts';

/** A page that renders without the Ask panel. */
export const FRONTEND_OFF = 'off';
const PAGE_PATH = '/';
const PAGE_TIMEOUT_MS = 15_000;
const HTTP_OK = 200;
const LOCALES = ['en', 'de'] as const;
const PANEL_TAG = /<[^>]*\bdata-ask-work\b[^>]*>/;
const MODE_ATTRIBUTE = /\bdata-mode\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/;

export type PageGet = (options: {
  origin: string;
  path: string;
  acceptLanguage: string;
}) => Promise<BrowserResponse>;

/**
 * The mode the page's Ask panel reports; `off` when it has no panel and null
 * when the panel names no mode.
 */
export function askModeOf(html: string): string | null {
  const tag = PANEL_TAG.exec(html)?.[0];
  if (!tag) return FRONTEND_OFF;
  const match = MODE_ATTRIBUTE.exec(tag);
  const mode = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  return mode || null;
}

const getPage: PageGet = ({ origin, path, acceptLanguage }) =>
  browserRequest({
    transport: new URL(origin),
    identity: browserIdentity(origin),
    method: 'GET',
    body: '',
    path,
    timeoutMs: PAGE_TIMEOUT_MS,
    headers: { 'Accept-Language': acceptLanguage },
  });

/** The mode each locale's built page reports; null = could not be read. */
export async function observeFrontend({
  origin,
  get = getPage,
}: {
  origin: string;
  get?: PageGet;
}) {
  const seen: Record<(typeof LOCALES)[number], string | null> = {
    en: null,
    de: null,
  };
  for (const locale of LOCALES) {
    try {
      const response = await get({
        origin,
        path: PAGE_PATH,
        acceptLanguage: locale,
      });
      seen[locale] =
        response.status === HTTP_OK ? askModeOf(response.text) : null;
    } catch {
      seen[locale] = null;
    }
  }
  return seen;
}
