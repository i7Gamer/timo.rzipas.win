import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chooseEvaluatorRanker } from '../../../tests/ask/ranker-source';

const README = readFileSync('services/ask/README.md', 'utf8');
const STEP = /^3\. Run the release evaluation.*$/m;
const COMMAND = /`((?:ASK_\w+=\S+ )?node tests\/ask\/evaluate\.ts[^`]*)`/g;
const PLACEHOLDER_PORT = 4535;

const commands = [...(README.match(STEP)?.[0] ?? '').matchAll(COMMAND)].map(
  (match) => match[1]!,
);

function options(command: string) {
  const url = /ASK_RANKER_URL=(\S+)/.exec(command)?.[1];
  const port = command.includes('--rank-port') ? PLACEHOLDER_PORT : undefined;
  return {
    url,
    graniteLocal: command.includes('ASK_GRANITE=local'),
    rankPort: port,
  };
}

describe('release checklist step 3 commands', () => {
  it('gives one native and one container command, both with --release', () => {
    expect(commands).toHaveLength(2);
    for (const command of commands) expect(command).toContain('--release');
  });

  it.each([0, 1])('command %i is accepted by the ranker choice', (index) => {
    const make = { http: () => 'http', local: () => 'local' } as never;
    expect(() =>
      chooseEvaluatorRanker(options(commands[index]!), make),
    ).not.toThrow();
  });

  it('the native command uses the loopback worker, the container one the service', () => {
    const make = { http: () => 'http', local: () => 'local' } as never;
    const [native, container] = commands as [string, string];
    expect(chooseEvaluatorRanker(options(native), make)).toBe('local');
    expect(chooseEvaluatorRanker(options(container), make)).toBe('http');
  });

  it('the old combined form would have been refused', () => {
    expect(() =>
      chooseEvaluatorRanker({
        url: 'http://ask-ranker:4515',
        graniteLocal: false,
        rankPort: PLACEHOLDER_PORT,
      }),
    ).toThrow(/cannot be combined/);
  });
});
