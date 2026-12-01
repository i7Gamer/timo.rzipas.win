// One release attempt: it runs the evaluator twice, as two separate and
// quota-isolated phases (the gate, then the recovery), and joins their
// evidence into a versioned receipt. Only that receipt can say "releasable".
// release.ts is the bootstrap that names and records the attempt first.
//
// Every evaluator flag is passed to both phases; the attempt chooses --gate,
// --recovery, the report paths and the route arguments itself. For a remote
// model server (llama-server) it starts ONE forwarding route before the gate,
// uncut, and keeps it for the recovery, which asks the release to cut and
// restore it. Every attempt has its own ID, phase reports and result; the
// release process, not a phase child, undoes only the Docker pause it made.
import { execFile, spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { latencyLines } from './latency.ts';
import { startCuttableProxy } from './ollama-proxy.ts';
import type { PhaseName } from './receipt.ts';
import { flagValue } from './remote-ollama.ts';
import {
  STAGED_SERVICES,
  composeAdapter,
  stagingLedger,
} from './release-docker.ts';
import { directRouteRequest } from './release-direct.ts';
import { publishVerdict } from './release-publish.ts';
import {
  dockerCommand,
  isRouteRequest,
  releaseRoutePlan,
  routePhaseArgs,
  startReleaseRoute,
  stripRouteFlags,
} from './release-route.ts';
import {
  ATTEMPT_FLAG,
  attemptPaths,
  parsePhaseEvidence,
  phaseArgs,
  runRelease,
  unfinishedReceipt,
  type PhaseRun,
} from './release-run.ts';

const EVALUATOR = fileURLToPath(new URL('./evaluate.ts', import.meta.url));
const RECEIPT_FLAG = '--receipt';
const IPC_STDIO: ['inherit', 'inherit', 'inherit', 'ipc'] = [
  'inherit',
  'inherit',
  'inherit',
  'ipc',
];
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
const COMPOSE_FILE = 'deploy/docker-compose.ask.yml';
const RESET_PROJECT_FLAG = '--reset-compose-project';
const HTTP_FLAG = '--http';
const run = promisify(execFile);

/**
 * Runs one attempt. Throws before anything starts on a bad command line (the
 * bootstrap then publishes a rejected verdict); otherwise publishes the
 * attempt's receipt and returns the process exit code.
 */
export async function runReleaseAttempt({
  attemptId,
  receiptPath,
  argv,
}: {
  attemptId: string;
  receiptPath: string;
  argv: string[];
}): Promise<number> {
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
  const httpUrl = flagValue(argv, HTTP_FLAG);

  // Fail on a bad command line, or a model server with no way to be cut,
  // before anything starts.
  const plan = releaseRoutePlan(argv, process.env);
  phaseArgs(common, 'gate', reportPath('gate'), attemptArgs);
  if (project && !httpUrl)
    throw new Error(`${RESET_PROJECT_FLAG} needs ${HTTP_FLAG} <url>`);

  let child: ReturnType<typeof spawn> | undefined;
  let interrupted = false;
  // A signal ends the phase child; the release then undoes its own Docker
  // changes and publishes an interrupted receipt, never a stale or partial pass.
  const onSignal = () => {
    interrupted = true;
    child?.kill();
  };
  for (const signal of SIGNALS) process.once(signal, onSignal);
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

  const docker = dockerCommand(process.env);
  const adapter =
    project && httpUrl
      ? composeAdapter(
          async (args) =>
            run(docker.file, [...docker.prefix, ...args], {
              encoding: 'utf8',
            }),
          project,
          COMPOSE_FILE,
          new URL(httpUrl).origin,
        )
      : null;
  // A local Ollama is paused through Compose; a remote one is reached through
  // the proxy, so there is nothing of Docker's for this run to stage or undo.
  const ledger = adapter
    ? stagingLedger(adapter, plan.kind === 'proxy' ? [] : STAGED_SERVICES)
    : null;
  let receipt = await runRelease({
    attemptId,
    prepare: ledger ? () => ledger.begin() : undefined,
    cleanup: ledger ? () => ledger.restore() : undefined,
    startRoute: () => startReleaseRoute(plan, startCuttableProxy),
    // Through the proxy nothing proves the direct route: ask once without it.
    directRoute:
      plan.kind === 'proxy' && httpUrl
        ? (host) => directRouteRequest({ httpUrl, host })
        : undefined,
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
  for (const signal of SIGNALS) process.removeListener(signal, onSignal);
  if (interrupted) {
    const note = unfinishedReceipt(attemptId, 'was interrupted');
    receipt = {
      ...receipt,
      blockers: [...note.blockers.slice(0, 1), ...receipt.blockers],
      releasable: false,
    };
  }
  const outcome = await publishVerdict(receiptPath, receipt, {
    immutable: true,
  });
  console.log(
    receipt.releasable
      ? `release receipt: releasable (${receiptPath})`
      : `release receipt: diagnostics only, not a release (${receiptPath})`,
  );
  if (!outcome.published)
    console.log(
      ` note: a newer attempt (${outcome.supersededBy}) is current; this result is kept only in its own file`,
    );
  for (const blocker of receipt.blockers) console.log(' - ' + blocker);
  for (const note of receipt.notes ?? []) console.log(' note: ' + note);
  for (const line of latencyLines(receipt.latency)) console.log(line);
  return receipt.releasable ? 0 : 1;
}
