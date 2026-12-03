/// <reference types="vitest/config" />
import { getViteConfig } from 'astro/config';

export default getViteConfig({
  test: {
    include: ['src/**/*.test.{ts,js}'],
    // The gateway defaults to llama-server and fails closed without its
    // settings. Tests that import it mean the Ollama runtime unless they set
    // ASK_MODEL_RUNTIME themselves (llama-runtime.test.ts clears it).
    env: { ASK_MODEL_RUNTIME: 'ollama' },
  },
});
