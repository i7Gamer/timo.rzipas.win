// Disposable stand-ins for the cold-path exit test (cold-cli.test.ts). Run as
// scripts by node: `docker` (the ASK_EVAL_DOCKER_SCRIPT seam), the instance
// probe and the restart hook. Their whole world is the JSON file named by
// FAKE_STACK_STATE; nothing here touches Docker or a real model.
import { readFileSync, writeFileSync } from 'node:fs';

export interface FakeInstance {
  pid: number;
  startTime: string;
  ggufSha256: string;
  templateSha256: string;
  profileSha256?: string;
  backend?: 'cpu' | 'gpu';
  gpuLayers?: number;
}

export interface FakeStackState {
  project: string;
  sitePort: number;
  /** The `ask` container's environment (printenv lines). */
  askEnv: string[];
  /** The process that owns the model listener now. */
  instance: FakeInstance;
  /** What a restart turns the instance into; null = it stays as it is. */
  afterRestart: FakeInstance | null;
  /** Milliseconds the restart hook takes (a slow hook spends the budget). */
  restartMs: number;
  /** Every command each script received. */
  calls: string[];
}

const NEWLINE = String.fromCharCode(10);
const stateFile = () => process.env.FAKE_STACK_STATE!;
const load = (): FakeStackState =>
  JSON.parse(readFileSync(stateFile(), 'utf8'));
const save = (state: FakeStackState) =>
  writeFileSync(stateFile(), JSON.stringify(state));

/** The compose subcommand's answer; anything else prints nothing. */
function composeAnswer(state: FakeStackState, args: string[]) {
  const [command, ...rest] = args.slice(args.indexOf('-f') + 2);
  if (command === 'port') return `127.0.0.1:${state.sitePort}`;
  if (command === 'config') return ['website', 'ask'].join('\n');
  if (command === 'ps') return 'ask-container-id';
  if (command === 'exec' && rest.includes('printenv'))
    return rest[rest.length - 1] === 'printenv'
      ? state.askEnv.join(NEWLINE)
      : '';
  return '';
}

const [, , first, ...others] = process.argv;
const role = first === 'probe' || first === 'restart' ? first : 'docker';
const state = load();
state.calls.push(
  [role, ...(role === 'docker' ? [first, ...others] : others)].join(' '),
);
if (role === 'docker') {
  save(state);
  process.stdout.write(composeAnswer(state, [first, ...others]) + NEWLINE);
} else if (role === 'probe') {
  save(state);
  process.stdout.write(JSON.stringify(state.instance));
} else {
  if (state.afterRestart) state.instance = state.afterRestart;
  save(state);
  setTimeout(() => process.exit(0), state.restartMs);
}
