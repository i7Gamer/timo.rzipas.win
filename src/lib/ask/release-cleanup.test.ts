// Fix 3, item 5: the parent release process owns cleanup. An interrupted
// phase can never leave a paused staged container, and a diagnostic Docker
// adapter can never be production evidence. No real Docker is touched: every
// case uses a fake adapter or a fake docker command.
import { describe, expect, it } from 'vitest';
import {
  STAGED_SERVICES,
  composeAdapter,
  restoreStagedServices,
  type DockerAdapter,
} from '../../../tests/ask/release-docker.ts';
import { runRelease } from '../../../tests/ask/release-run.ts';
import type { PhaseName } from '../../../tests/ask/receipt.ts';
import { ATTEMPT, evidence } from './release-evidence.ts';

const PROJECT = 'ask-release';
const COMPOSE_FILE = 'deploy/docker-compose.ask.yml';

/** A fake Docker whose paused set is the state the cleanup must empty. */
function fakeDocker(
  kind: DockerAdapter['kind'] = 'production',
  paused: string[] = [],
  failOn?: string,
) {
  const state = new Set(paused);
  const adapter: DockerAdapter = {
    kind,
    pausedServices: async () => [...state],
    unpause: async (service) => {
      if (service === failOn) throw new Error(`${service} would not unpause`);
      state.delete(service);
    },
  };
  return { adapter, state };
}

const green = async (phase: PhaseName) => ({
  evidence: evidence(phase),
  exitCode: 0,
});

describe('restoreStagedServices', () => {
  it('unpauses what the evaluator staged and reports it', async () => {
    const { adapter, state } = fakeDocker('production', ['ollama']);
    const result = await restoreStagedServices(adapter);
    expect(state.size).toBe(0);
    expect(result).toEqual({
      adapter: 'production',
      restored: ['ollama'],
      failures: [],
    });
  });

  it('leaves services it does not stage alone', async () => {
    const { adapter, state } = fakeDocker('production', ['ollama', 'website']);
    await restoreStagedServices(adapter);
    expect([...state]).toEqual(['website']);
  });

  it('does nothing when nothing is paused', async () => {
    const { adapter } = fakeDocker();
    expect((await restoreStagedServices(adapter)).restored).toEqual([]);
  });

  it('says so when a service will not unpause, and still tries the rest', async () => {
    const { adapter } = fakeDocker('production', ['ollama'], 'ollama');
    const result = await restoreStagedServices(adapter);
    expect(result.failures).toEqual(['ollama would not unpause']);
    expect(result.restored).toEqual([]);
  });

  it('says so when the paused state cannot be read', async () => {
    const adapter: DockerAdapter = {
      kind: 'production',
      pausedServices: async () => {
        throw new Error('docker is not running');
      },
      unpause: async () => undefined,
    };
    expect((await restoreStagedServices(adapter)).failures).toEqual([
      'could not read the paused services: docker is not running',
    ]);
  });

  it('stages only the model server', () => {
    expect(STAGED_SERVICES).toEqual(['ollama']);
  });
});

describe('composeAdapter', () => {
  it('reads and unpauses through the evaluated Compose project only', async () => {
    const calls: string[][] = [];
    const adapter = composeAdapter(
      async (args) => {
        calls.push(args);
        return { stdout: args.includes('--services') ? 'ollama\nask\n' : '' };
      },
      PROJECT,
      COMPOSE_FILE,
    );
    expect(adapter.kind).toBe('production');
    expect(await adapter.pausedServices()).toEqual(['ollama', 'ask']);
    await adapter.unpause('ollama');
    const prefix = ['compose', '-p', PROJECT, '-f', COMPOSE_FILE];
    expect(calls).toEqual([
      [...prefix, 'ps', '--status', 'paused', '--services'],
      [...prefix, 'unpause', 'ollama'],
    ]);
  });
});

describe('the release owns cleanup', () => {
  it('unpauses after a phase that was interrupted mid-outage', async () => {
    const { adapter, state } = fakeDocker();
    const order: string[] = [];
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      cleanup: async () => {
        order.push('cleanup');
        return restoreStagedServices(adapter);
      },
      runPhase: async (phase) => {
        order.push(phase);
        if (phase === 'recovery') {
          state.add('ollama'); // the child paused it, then was killed
          throw new Error('the recovery child was interrupted');
        }
        return green(phase);
      },
    });
    expect(state.size).toBe(0);
    expect(order.indexOf('cleanup', order.indexOf('recovery'))).toBeGreaterThan(
      order.indexOf('recovery'),
    );
    expect(receipt.releasable).toBe(false);
    expect(receipt.cleanup?.restored).toEqual(['ollama']);
  });

  it('cleans up even when the route cannot be set up', async () => {
    const { adapter, state } = fakeDocker('production', ['ollama']);
    await runRelease({
      attemptId: ATTEMPT,
      startRoute: async () => {
        throw new Error('port in use');
      },
      cleanup: () => restoreStagedServices(adapter),
      runPhase: green,
    });
    expect(state.size).toBe(0);
  });

  it('releases a clean run cleaned by a production adapter', async () => {
    const { adapter } = fakeDocker();
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      cleanup: () => restoreStagedServices(adapter),
      runPhase: green,
    });
    expect(receipt.blockers).toEqual([]);
    expect(receipt.releasable).toBe(true);
    expect(receipt.cleanup).toEqual({
      adapter: 'production',
      restored: [],
      failures: [],
    });
  });

  it('a diagnostic Docker adapter can never qualify as production evidence', async () => {
    const { adapter } = fakeDocker('diagnostic');
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      cleanup: () => restoreStagedServices(adapter),
      runPhase: green,
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'a diagnostic Docker adapter cannot qualify as production evidence',
    );
  });

  it('a cleanup that fails blocks an otherwise green run', async () => {
    const { adapter } = fakeDocker('production', ['ollama'], 'ollama');
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      cleanup: () => restoreStagedServices(adapter),
      runPhase: green,
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'cleanup failed: ollama would not unpause',
    );
  });

  it('a cleanup that throws blocks and does not hide the phases', async () => {
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      cleanup: async () => {
        throw new Error('adapter crashed');
      },
      runPhase: green,
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain('cleanup failed: adapter crashed');
  });
});
