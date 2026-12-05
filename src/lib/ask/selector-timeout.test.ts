import { describe, expect, it } from 'vitest';
import {
  EXPERIMENTAL_SELECTOR_TIMEOUT_MS,
  RELEASE_SELECTOR_TIMEOUT_MS,
  effectiveSelectorTimeout,
  parseSelectorTimeout,
} from '../../../services/ask/selector-timeout';
import { parseSelectorTimeout as fromServer } from '../../../services/ask/server';

describe('selector deadline configuration', () => {
  it('leaves an unset or empty value to the default', () => {
    expect(parseSelectorTimeout(undefined)).toBeUndefined();
    expect(parseSelectorTimeout('')).toBeUndefined();
  });

  it.each([
    [String(RELEASE_SELECTOR_TIMEOUT_MS), RELEASE_SELECTOR_TIMEOUT_MS],
    [
      String(EXPERIMENTAL_SELECTOR_TIMEOUT_MS),
      EXPERIMENTAL_SELECTOR_TIMEOUT_MS,
    ],
  ])('accepts %s', (value, expected) => {
    expect(parseSelectorTimeout(value)).toBe(expected);
  });

  it.each(['6500', '0', '-6000', '6000ms', ' 6000', '6e3', 'abc'])(
    'refuses %j',
    (value) => {
      expect(() => parseSelectorTimeout(value)).toThrow(
        /ASK_SELECTOR_TIMEOUT_MS must be 6000 or 8000/,
      );
    },
  );

  it('resolves the effective value, defaulting to the release deadline', () => {
    expect(effectiveSelectorTimeout(undefined)).toBe(
      RELEASE_SELECTOR_TIMEOUT_MS,
    );
    expect(effectiveSelectorTimeout('8000')).toBe(
      EXPERIMENTAL_SELECTOR_TIMEOUT_MS,
    );
    expect(() => effectiveSelectorTimeout('6500')).toThrow();
  });

  it('is the same parser the gateway uses', () => {
    expect(fromServer).toBe(parseSelectorTimeout);
  });
});
