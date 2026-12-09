// A disposable stand-in for the `docker` CLI, used only by the release CLI
// acceptance tests (through ASK_EVAL_DOCKER_SCRIPT). It never talks to Docker:
// its whole world is the JSON file named by FAKE_DOCKER_STATE, and it logs every
// command it is given there.
import { readFileSync, writeFileSync } from 'node:fs';

export interface FakeContainer {
  id: string;
  paused: boolean;
}

export interface FakeDockerState {
  /** The only Compose project this fake knows. */
  project: string;
  /** The port its site publishes. */
  publishedPort: number;
  services: string[];
  containers: Record<string, FakeContainer>;
  /** Every command received, in order. */
  calls: string[];
  /** When the call counter reaches `at`, the containers become `containers`. */
  mutation?: { at: number; containers: Record<string, FakeContainer> };
  /** Every command fails, as when the Docker daemon is not running. */
  down?: boolean;
}

const state: FakeDockerState = JSON.parse(
  readFileSync(process.env.FAKE_DOCKER_STATE!, 'utf8'),
);
const args = process.argv.slice(2);
state.calls.push(args.join(' '));
if (state.mutation && state.calls.length >= state.mutation.at) {
  state.containers = state.mutation.containers;
  delete state.mutation;
}
const save = () =>
  writeFileSync(process.env.FAKE_DOCKER_STATE!, JSON.stringify(state));
const fail = (text: string): never => {
  save();
  process.stderr.write(text + '\n');
  return process.exit(1);
};
const say = (text: string) => {
  save();
  process.stdout.write(text + '\n');
};

if (state.down) fail('Cannot connect to the Docker daemon');
if (args[0] === 'unpause') {
  const found = Object.values(state.containers).find(
    (container) => container.id === args[1],
  );
  if (!found) fail(`No such container: ${args[1]}`);
  else found.paused = false;
  say(args[1]);
} else if (args[0] === 'compose') {
  const project = args[args.indexOf('-p') + 1];
  const rest = args.slice(args.indexOf('-f') + 2);
  if (project !== state.project) fail(`no such project: ${project}`);
  const [command] = rest;
  if (command === 'port') say(`127.0.0.1:${state.publishedPort}`);
  else if (command === 'config') say(state.services.join('\n'));
  else if (command === 'ps') {
    const service = rest[rest.length - 1];
    const wantPaused = rest.includes('--status');
    const found = state.containers[service];
    say(found && (!wantPaused || found.paused) ? found.id : '');
  } else if (command === 'pause' || command === 'unpause') {
    const found = state.containers[rest[1]];
    if (found) found.paused = command === 'pause';
    say('');
  } else say('');
} else say('[]');
