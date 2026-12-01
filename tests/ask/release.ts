// The one release command (release-main.ts says what an attempt does):
//
//   node tests/ask/release.ts --candidate-sha <sha> --http <loopback url> \
//     --reset-compose-project <project> [other evaluator flags]
//
// This file is only the bootstrap. Before it imports anything that could fail
// or validates a single flag, it gives the attempt a pending, non-success
// verdict; a rejected command line replaces that with a rejected one. A stale
// pass can therefore never stay current after an attempt, and a late attempt
// can never replace a newer one. Exit code 1 unless releasable.
import { join } from 'node:path';
import {
  newAttemptId,
  pendingVerdict,
  publishVerdict,
  rejectedVerdict,
} from './release-publish.ts';

const RECEIPT_FLAG = '--receipt';
const DEFAULT_RECEIPT = join('.local-ask', 'release-receipt.json');
const argv = process.argv.slice(2);
const flagAt = argv.indexOf(RECEIPT_FLAG);
const receiptPath = (flagAt >= 0 && argv[flagAt + 1]) || DEFAULT_RECEIPT;
const attemptId = newAttemptId();

await publishVerdict(receiptPath, pendingVerdict(attemptId), {
  immutable: false,
});
try {
  const { runReleaseAttempt } = await import('./release-main.ts');
  process.exitCode = await runReleaseAttempt({ attemptId, receiptPath, argv });
} catch (error) {
  await publishVerdict(receiptPath, rejectedVerdict(attemptId, error), {
    immutable: true,
  });
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
