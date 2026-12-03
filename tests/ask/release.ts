// The one release command (release-main.ts says what an attempt does):
//
//   node tests/ask/release.ts --candidate-sha <sha> --http <loopback url> \
//     --reset-compose-project <project> [other evaluator flags]
//
// This file is only the bootstrap. Before it imports anything that could fail
// or validates a single flag, it registers the attempt on its stack (a monotonic
// generation, shared by every receipt path of that stack) and replaces the
// stack's receipts with a pending, non-success verdict. A stale pass can never
// stay current after an attempt, and only the latest live generation can update
// the current receipt. Exit code 1 unless it is releasable AND current.
import { join } from 'node:path';
import {
  exitCodeFor,
  newAttemptId,
  publishVerdict,
  registerAttempt,
  rejectedVerdict,
  stackKey,
} from './release-publish.ts';

const RECEIPT_FLAG = '--receipt';
const PROJECT_FLAG = '--reset-compose-project';
const HTTP_FLAG = '--http';
const DEFAULT_RECEIPT = join('.local-ask', 'release-receipt.json');
const argv = process.argv.slice(2);
const valueOf = (flag: string) => {
  const at = argv.indexOf(flag);
  return at >= 0 ? argv[at + 1] : undefined;
};
const originOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
};
const receiptPath = valueOf(RECEIPT_FLAG) || DEFAULT_RECEIPT;
const attemptId = newAttemptId();
const registration = await registerAttempt({
  stack: stackKey({
    project: valueOf(PROJECT_FLAG),
    origin: originOf(valueOf(HTTP_FLAG)),
    receiptPath,
  }),
  attemptId,
  receiptPath,
});
try {
  const { runReleaseAttempt } = await import('./release-main.ts');
  process.exitCode = await runReleaseAttempt({
    attemptId,
    receiptPath,
    argv,
    registration,
  });
} catch (error) {
  const outcome = await publishVerdict(
    receiptPath,
    rejectedVerdict(attemptId, error),
    { immutable: true, registration },
  );
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = exitCodeFor(false, outcome);
}
