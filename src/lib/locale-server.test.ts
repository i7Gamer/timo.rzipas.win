import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  localeOf,
  resolveInside,
  startLocaleServer,
} from '../../scripts/locale-server.ts';

const NOT_FOUND = 404;
const OK = 200;

describe('localeOf', () => {
  it('reads the lang cookie among others', () => {
    expect(localeOf('theme=dark; lang=de')).toBe('de');
    expect(localeOf('lang=en')).toBe('en');
  });
  it('falls back to the default for none or an unknown language', () => {
    expect(localeOf(undefined)).toBe('en');
    expect(localeOf('lang=fr')).toBe('en');
    expect(localeOf('theme=dark')).toBe('en');
  });
});

describe('resolveInside', () => {
  it('clamps a climbing path to the base', () => {
    expect(resolveInside('/base', '/a/b.html')).toMatch(
      /base[/\\]a[/\\]b\.html$/,
    );
    expect(resolveInside('/base', '/')).toMatch(/base[/\\]?$/);
    for (const url of ['/../secret', '/%2e%2e/secret'])
      expect(resolveInside('/base', url)).toMatch(/base[/\\]secret$/);
  });
});

describe('startLocaleServer', () => {
  let root = '';
  let origin = '';
  let close: () => Promise<void>;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'locale-server-'));
    for (const locale of ['en', 'de']) {
      mkdirSync(join(root, locale, 'about'), { recursive: true });
      writeFileSync(join(root, locale, 'index.html'), `home-${locale}`);
      writeFileSync(
        join(root, locale, 'about', 'index.html'),
        `about-${locale}`,
      );
      writeFileSync(join(root, locale, 'file.pdf'), 'pdf');
      writeFileSync(join(root, locale, 'blob.bin'), 'bin');
    }
    ({ origin, close } = await startLocaleServer(root));
  });
  afterAll(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  const get = (path: string, cookie?: string) =>
    fetch(origin + path, { headers: cookie ? { cookie } : {} });

  it('serves the tree the cookie names, directory indexes included', async () => {
    expect(await (await get('/', 'lang=de')).text()).toBe('home-de');
    expect(await (await get('/about/', 'lang=en')).text()).toBe('about-en');
    expect(await (await get('/')).text()).toBe('home-en');
  });
  it('sets content types and varies on the cookie', async () => {
    const pdf = await get('/file.pdf');
    expect(pdf.status).toBe(OK);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('vary')).toBe('Cookie');
    expect((await get('/blob.bin')).headers.get('content-type')).toBe(
      'application/octet-stream',
    );
  });
  it('answers 404 for a missing file, a bare directory and an escape', async () => {
    expect((await get('/missing')).status).toBe(NOT_FOUND);
    mkdirSync(join(root, 'en', 'empty'));
    expect((await get('/empty/')).status).toBe(NOT_FOUND);
    expect((await get('/%2e%2e/de/index.html')).status).toBe(NOT_FOUND);
    expect((await get('/%zz')).status).toBe(NOT_FOUND);
  });
});
