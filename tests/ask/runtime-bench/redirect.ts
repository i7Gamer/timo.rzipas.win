// The gateway's Ollama address is fixed in services/ask/ollama.ts. Rather than
// edit it, the harness rewrites those requests to the adapter's loopback port.
import { LOOPBACK, localPorts } from '../../../services/ask/local-profile.ts';

export const GATEWAY_OLLAMA_ORIGIN = `http://${LOOPBACK}:${localPorts.ollama}`;

/** Sends fetches aimed at `from` to `to`; the returned function undoes it. */
export function redirectFetch(from: string, to: string): () => void {
  const original = globalThis.fetch;
  const swap = (url: string) =>
    url.startsWith(from) ? to + url.slice(from.length) : url;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init) => {
    if (typeof input === 'string') return original(swap(input), init);
    if (input instanceof URL) return original(swap(input.href), init);
    if (input instanceof Request)
      return original(new Request(swap(input.url), input), init);
    return original(input, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/**
 * The origin the gateway really calls (OLLAMA_URL, set from ASK_OLLAMA_URL at
 * import), so an exported setting cannot bypass the adapter. Only the Ollama
 * runtime is driven: its requests are what the adapter translates.
 */
export function resolveGatewayTransport(runtime: string, ollamaUrl: string) {
  if (runtime !== 'ollama')
    throw new Error(
      `ASK_MODEL_RUNTIME=${runtime} is set; the benchmark drives the Ollama selector, so unset it`,
    );
  return ollamaUrl.replace(/\/$/, '');
}
