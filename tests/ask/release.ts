// The one release command. It runs the evaluator twice, as two separate and
// quota-isolated phases (the gate, then the recovery), and joins their
// evidence into a versioned receipt. Only that receipt can say "releasable".
//
//   node tests/ask/release.ts --candidate-sha <sha> --http <loopback url> \
//     --reset-compose-project <project> [other evaluator flags]
//
// Every evaluator flag is passed to both phases; the command chooses --gate,
// --recovery and the report paths itself. Exit code 1 unless releasable.
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { flagValue } from './remote-ollama.ts';
import { parsePhaseEvidence, phaseArgs, runRelease } from './release-run.ts';
import type { PhaseName } from './receipt.ts';

const EVALUATOR = 'tests/ask/evaluate.ts';
const RECEIPT_FLAG = '--receipt';
const DEFAULT_OUT_DIR = '.local-ask';
const DEFAULT_RECEIPT = join(DEFAULT_OUT_DIR, 'release-receipt.json');

const argv = process.argv.slice(2);
const receiptPath = flagValue(argv, RECEIPT_FLAG) ?? DEFAULT_RECEIPT;
const common = argv.filter((arg, index) => {
  const owned = arg === RECEIPT_FLAG || argv[index - 1] === RECEIPT_FLAG;
  return !owned;
});
const reportPath = (phase: PhaseName) =>
  join(dirname(receiptPath), `release-${phase}.json`);

/** Runs the evaluator for one phase; resolves with its exit code. */
const evaluate = (args: string[]) =>
  new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, [EVALUATOR, ...args], {
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', resolve);
  });

// Fail on a bad command line before anything starts.
phaseArgs(common, 'gate', reportPath('gate'));
await mkdir(dirname(receiptPath), { recursive: true });
const receipt = await runRelease({
  runPhase: async (phase) => {
    const report = reportPath(phase);
    // A report from an earlier run must never stand in for this phase.
    await rm(report, { force: true });
    await evaluate(phaseArgs(common, phase, report));
    return parsePhaseEvidence(
      JSON.parse(await readFile(report, 'utf8')),
      phase,
    );
  },
});
await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
console.log(
  receipt.releasable
    ? `release receipt: releasable (${receiptPath})`
    : `release receipt: diagnostics only, not a release (${receiptPath})`,
);
for (const blocker of receipt.blockers) console.log(' - ' + blocker);
if (!receipt.releasable) process.exitCode = 1;
