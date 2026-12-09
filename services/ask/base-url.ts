/**
 * Parses a runtime base URL setting. Only an http(s) origin is accepted, so
 * the value can hold no credentials, path, query or fragment. The error names
 * the setting and never quotes the value.
 */
export function parseBaseUrl(value: string, setting: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  // The href of a bare origin is exactly that origin plus one slash; any
  // userinfo, path, query or fragment (even an empty one) makes it differ.
  if (
    !url ||
    value !== value.trim() ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.href !== url.origin + '/'
  )
    throw new Error(
      `${setting} must be an http(s) base URL without credentials, path, query or fragment`,
    );
  return url.origin;
}
