// A release phase credits only its own fixture manifest. The evaluator's suite
// switches select questions for ordinary runs; on a gate or recovery phase
// they would change nothing that is credited, so they are rejected.
export const SUITE_SWITCH_FLAGS = [
  '--routing',
  '--misses',
  '--paraphrases',
  '--original',
  '--answers',
] as const;
const RELEASE_PHASE_FLAGS = ['--gate', '--recovery'];

/** The suite switches present on a command line. */
export const suiteSwitches = (argv: readonly string[]) =>
  SUITE_SWITCH_FLAGS.filter((flag) => argv.includes(flag));

/** Throws when a release phase is combined with a suite switch. */
export function assertReleaseSuite(argv: readonly string[]) {
  if (!RELEASE_PHASE_FLAGS.some((flag) => argv.includes(flag))) return;
  const [flag] = suiteSwitches(argv);
  if (flag)
    throw new Error(
      `${flag} does not change the credited questions of a release phase; remove it`,
    );
}
