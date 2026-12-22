/// <reference types="vitest/config" />
import { getViteConfig } from 'astro/config';

/**
 * Test workers per run. Vitest's default is one per logical core, which on a
 * many-core dev machine running several checkouts at once fills its memory;
 * `--maxWorkers` on the command line still overrides this.
 */
const MAX_TEST_WORKERS = 4;

export default getViteConfig({
  test: {
    include: ['src/**/*.test.{ts,js}'],
    maxWorkers: MAX_TEST_WORKERS,
  },
});
