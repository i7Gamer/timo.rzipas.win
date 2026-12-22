import { copyFile } from 'node:fs/promises';
import { defineConfig } from 'astro/config';
import type { AstroIntegration } from 'astro';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import locales from './src/i18n/locales.json';
import { localPorts, LOOPBACK } from './services/ask/local-profile';
import { PET_SOURCE_PATH } from './src/lib/ask/catalog';

const DEFAULT_LOCALE = locales[0];
// One `astro build` per locale (see scripts/build.mjs); nginx picks the tree at request time.
const locale = process.env.LOCALE ?? DEFAULT_LOCALE;
if (!locales.includes(locale)) {
  throw new Error(
    `Unknown LOCALE "${locale}" — expected one of: ${locales.join(', ')}`,
  );
}

const askMode = process.env.ASK_WORK ?? 'off';
if (!['off', 'local'].includes(askMode)) {
  throw new Error('ASK_WORK must be off or local');
}
const askPreview = {
  host: LOOPBACK,
  port: locale === 'de' ? localPorts.de : localPorts.en,
  strictPort: true,
  proxy: {
    '^/api/ask$': {
      target: `http://${LOOPBACK}:${localPorts.gateway}`,
      changeOrigin: false,
    },
  },
};

export default defineConfig({
  site: 'https://timo.rzipas.win',
  outDir:
    askMode === 'off' ? `./dist/${locale}` : `./dist/ask-${askMode}/${locale}`,
  integrations: [
    sitemap(),
    ...(askMode === 'off'
      ? []
      : [
          {
            // The chat cites this text for the cats, which no page describes.
            name: 'ask-pet-source',
            hooks: {
              'astro:build:done': ({ dir }) =>
                copyFile(
                  new URL('./src/data/ask/pets.txt', import.meta.url),
                  new URL(PET_SOURCE_PATH.slice(1), dir),
                ),
            },
          } satisfies AstroIntegration,
        ]),
  ],
  ...(askMode === 'off'
    ? {}
    : { server: { host: askPreview.host, port: askPreview.port } }),
  security: {
    // Page-level policy in a <meta>, with a hash for every inline script and
    // style Astro emits; deploy/security-headers.conf carries only what a
    // <meta> cannot (frame-ancestors). src/deploy.test.ts keeps both in step.
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
      ],
    },
  },
  vite: {
    plugins: [tailwindcss()],
    server: {
      ...(askMode === 'off' ? {} : askPreview),
      // Vite replaces rather than extends this list.
      fs: {
        deny: [
          '.env',
          '.env.*',
          '*.{crt,pem,key,p12,pfx,cer,der}',
          '.npmrc',
          '.yarnrc.yml',
          '**/.git/**',
          '**/.local-ask/**',
        ],
      },
    },
    ...(askMode === 'off' ? {} : { preview: askPreview }),
    define: {
      'import.meta.env.SITE_LOCALE': JSON.stringify(locale),
      'import.meta.env.ASK_WORK_MODE': JSON.stringify(askMode),
    },
  },
});
