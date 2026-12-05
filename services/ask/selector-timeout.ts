// The selector deadline, parsed once for the gateway and the evaluator so a
// score is always measured under the deadline the gateway would really use.

/** The reviewed deadline, and the gateway's default. A release attests this. */
export const RELEASE_SELECTOR_TIMEOUT_MS = 6_000;
/** Allowed for experiments only; a release run refuses it. */
export const EXPERIMENTAL_SELECTOR_TIMEOUT_MS = 8_000;

const ALLOWED = [RELEASE_SELECTOR_TIMEOUT_MS, EXPERIMENTAL_SELECTOR_TIMEOUT_MS];

/** ASK_SELECTOR_TIMEOUT_MS: unset (the default), the reviewed 6,000 ms, or the experimental 8,000 ms. */
export function parseSelectorTimeout(value: string | undefined) {
  if (!value) return undefined;
  if (!ALLOWED.map(String).includes(value))
    throw new Error(
      `ASK_SELECTOR_TIMEOUT_MS must be ${RELEASE_SELECTOR_TIMEOUT_MS} or ${EXPERIMENTAL_SELECTOR_TIMEOUT_MS}`,
    );
  return Number(value);
}

/** The deadline in force: the parsed setting, else the reviewed default. */
export function effectiveSelectorTimeout(value: string | undefined) {
  return parseSelectorTimeout(value) ?? RELEASE_SELECTOR_TIMEOUT_MS;
}
