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
// and restore it. Exit code 1 unless releasable.
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latencyLines } from './latency.ts';
import { startCuttableProxy } from './ollama-proxy.ts';
import type { PhaseName } from './receipt.ts';
import { flagValue } from './remote-ollama.ts';
import {
  isRouteRequest,
  releaseRoutePlan,
  routePhaseArgs,
  startReleaseRoute,
  stripRouteFlags,
} from './release-route.ts';
import {
  parsePhaseEvidence,
  phaseArgs,
  runRelease,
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

const argv = process.argv.slice(2);
const receiptPath = flagValue(argv, RECEIPT_FLAG) ?? DEFAULT_RECEIPT;
const withoutReceipt = argv.filter((arg, index) => {
  const owned = arg === RECEIPT_FLAG || argv[index - 1] === RECEIPT_FLAG;
  return !owned;
});
// The route flags are the release's; the phases get their own per-phase ones.
const common = stripRouteFlags(withoutReceipt);
const reportPath = (phase: PhaseName) =>
  join(dirname(receiptPath), `release-${phase}.json`);

// Fail on a bad command line, or a model server with no way to be cut, before
// anything starts.
const plan = releaseRoutePlan(argv, process.env);
phaseArgs(common, 'gate', reportPath('gate'));

let child: ReturnType<typeof spawn> | undefined;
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
const receipt = await runRelease({
  startRoute: async () => {
    const route = await startReleaseRoute(plan, startCuttableProxy);
    // A signal ends the evaluator and closes the route before the exit.
    for (const signal of SIGNALS)
      process.once(signal, () => {
        child?.kill();
        void Promise.resolve(route?.close()).finally(() => process.exit(1));
      });
    return route;
  },
  runPhase: async (phase, route): Promise<PhaseRun> => {
    const report = reportPath(phase);
    // A report from an earlier run must never stand in for this phase.
    await rm(report, { force: true });
    const exitCode = await evaluate(
      phaseArgs(common, phase, report, routePhaseArgs(plan, phase)),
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
