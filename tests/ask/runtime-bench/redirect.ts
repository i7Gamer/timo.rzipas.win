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
