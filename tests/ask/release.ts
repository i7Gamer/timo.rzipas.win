// The one release command. It runs the evaluator twice, as two separate and
// quota-isolated phases (the gate, then the recovery), and joins their
// evidence into a versioned receipt. Only that receipt can say "releasable".
//
//   node tests/ask/release.ts --candidate-sha <sha> --http <loopback url> \
//     --reset-compose-project <project> [other evaluator flags]
//
// Every evaluator flag is passed to both phases; the command chooses --gate,
// --recovery, the report paths and the route arguments itself. For a remote
// model server (llama-server) the release starts ONE forwarding route before
// the gate, uncut, and keeps it for the recovery, which asks the release to cut
// and restore it. Every attempt has its own ID and its own phase reports; the
// release process, not a phase child, restores any Docker service a phase
// paused. Exit code 1 unless releasable.
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { latencyLines } from './latency.ts';
import { startCuttableProxy } from './ollama-proxy.ts';
import type { PhaseName } from './receipt.ts';
import { flagValue } from './remote-ollama.ts';
import { composeAdapter, restoreStagedServices } from './release-docker.ts';
import {
  isRouteRequest,
  releaseRoutePlan,
  routePhaseArgs,
  startReleaseRoute,
  stripRouteFlags,
} from './release-route.ts';
import {
  ATTEMPT_FLAG,
  attemptPaths,
  newAttemptId,
  parsePhaseEvidence,
  phaseArgs,
  runRelease,
  unfinishedReceipt,
  type PhaseRun,
} from './release-run.ts';

const EVALUATOR = fileURLToPath(new URL('./evaluate.ts', import.meta.url));
const RECEIPT_FLAG = '--receipt';
const DEFAULT_OUT_DIR = '.local-ask';
const DEFAULT_RECEIPT = join(DEFAULT_OUT_DIR, 'release-receipt.json');
const IPC_STDIO: ['inherit', 'inherit', 'inherit', 'ipc'] = [
  'inherit',
  'inherit',
  'inherit',
  'ipc',
];
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
const COMPOSE_FILE = 'deploy/docker-compose.ask.yml';
const RESET_PROJECT_FLAG = '--reset-compose-project';
const run = promisify(execFile);

// The attempt is named before anything else, preflight included.
const attemptId = newAttemptId();

const argv = process.argv.slice(2);
const receiptPath = flagValue(argv, RECEIPT_FLAG) ?? DEFAULT_RECEIPT;
const withoutReceipt = argv.filter((arg, index) => {
  const owned = arg === RECEIPT_FLAG || argv[index - 1] === RECEIPT_FLAG;
  return !owned;
});
// The route flags are the release's; the phases get their own per-phase ones.
const common = stripRouteFlags(withoutReceipt);
const paths = attemptPaths(receiptPath, attemptId);
const reportPath = (phase: PhaseName) => paths[phase];
const attemptArgs = [ATTEMPT_FLAG, attemptId];
const project = flagValue(argv, RESET_PROJECT_FLAG);

// Fail on a bad command line, or a model server with no way to be cut, before
// anything starts.
const plan = releaseRoutePlan(argv, process.env);
phaseArgs(common, 'gate', reportPath('gate'), attemptArgs);

let child: ReturnType<typeof spawn> | undefined;
let interrupted = false;
// A signal ends the phase child; the release then restores Docker itself and
// writes an interrupted receipt, never a stale or partial pass.
for (const signal of SIGNALS)
  process.once(signal, () => {
    interrupted = true;
    child?.kill();
  });
/** Runs the evaluator for one phase; answers the route requests it sends. */
const evaluate = (
  args: string[],
  onRequest: (message: unknown) => void,
): Promise<number | null> =>
  new Promise((resolve, reject) => {
    child = spawn(process.execPath, [EVALUATOR, ...args], {
      stdio: IPC_STDIO,
    });
    child.on('message', onRequest);
    child.on('error', reject);
    child.on('close', resolve);
  });

await mkdir(dirname(receiptPath), { recursive: true });
// Until this attempt finishes, the receipt path holds a diagnostic that names
// it: an earlier attempt's pass can never be read as this one's.
await writeFile(
  receiptPath,
  JSON.stringify(unfinishedReceipt(attemptId, 'has not finished'), null, 2) +
    '\n',
);
const adapter = project
  ? composeAdapter(
      async (args) => run('docker', args, { encoding: 'utf8' }),
      project,
      COMPOSE_FILE,
    )
  : null;
let receipt = await runRelease({
  attemptId,
  cleanup: adapter ? () => restoreStagedServices(adapter) : undefined,
  startRoute: () => startReleaseRoute(plan, startCuttableProxy),
  runPhase: async (phase, route): Promise<PhaseRun> => {
    if (interrupted) throw new Error('the release was interrupted');
    const report = reportPath(phase);
    // A report from an earlier run must never stand in for this phase.
    await rm(report, { force: true });
    const exitCode = await evaluate(
      phaseArgs(common, phase, report, [
        ...attemptArgs,
        ...routePhaseArgs(plan, phase),
      ]),
      (message) => {
        if (route && isRouteRequest(message))
          child?.send(route.answer(message));
      },
    );
    let evidence = null;
    try {
      evidence = parsePhaseEvidence(
        JSON.parse(await readFile(report, 'utf8')),
        phase,
      );
    } catch {
      /* no usable report: the join names the phase as missing */
    }
    return { evidence, exitCode };
  },
});
if (interrupted) {
  const note = unfinishedReceipt(attemptId, 'was interrupted');
  receipt = {
    ...receipt,
    blockers: [...note.blockers.slice(0, 1), ...receipt.blockers],
    releasable: false,
  };
}
await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
console.log(
  receipt.releasable
    ? `release receipt: releasable (${receiptPath})`
    : `release receipt: diagnostics only, not a release (${receiptPath})`,
);
for (const blocker of receipt.blockers) console.log(' - ' + blocker);
for (const note of receipt.notes ?? []) console.log(' note: ' + note);
for (const line of latencyLines(receipt.latency)) console.log(line);
if (!receipt.releasable) process.exitCode = 1;
