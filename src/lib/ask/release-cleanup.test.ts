// R1: the parent release process owns cleanup, and it undoes only what this
// attempt itself did: a pause it made, on the container it recorded, in the
// project and origin it verified. No real Docker is touched: every case uses a
// fake adapter or a fake docker command.
import { describe, expect, it } from 'vitest';
import {
  STAGED_SERVICES,
  composeAdapter,
  stagingLedger,
  type ContainerState,
  type DockerAdapter,
} from '../../../tests/ask/release-docker.ts';
import { runRelease } from '../../../tests/ask/release-run.ts';
import type { PhaseName } from '../../../tests/ask/receipt.ts';
import { ATTEMPT, evidence } from './release-evidence.ts';

const PROJECT = 'ask-release';
const COMPOSE_FILE = 'deploy/docker-compose.ask.yml';
const ORIGIN = 'http://127.0.0.1:8080';
const OLLAMA_ID = 'a'.repeat(64);
const REPLACEMENT_ID = 'b'.repeat(64);

interface FakeOptions {
  kind?: DockerAdapter['kind'];
  containers?: Record<string, ContainerState>;
  /** The project does not serve the tested origin. */
  wrongProject?: boolean;
  failUnpause?: boolean;
  failPause?: boolean;
}

/** A fake Docker; `calls` records every state change it was asked to make. */
function fakeDocker(options: FakeOptions = {}) {
  const containers = new Map(
    Object.entries(
      options.containers ?? { ollama: { id: OLLAMA_ID, paused: false } },
    ),
  );
  const calls: string[] = [];
  const adapter: DockerAdapter = {
    kind: options.kind ?? 'production',
    verifyTarget: async () => {
      if (options.wrongProject)
        throw new Error(
          `Compose project ${PROJECT} does not publish ${ORIGIN}`,
        );
    },
    inspect: async (service) => {
      const found = containers.get(service);
      return found ? { ...found } : null;
    },
    pause: async (id) => {
      calls.push(`pause ${id}`);
      if (options.failPause) throw new Error('would not pause');
      for (const state of containers.values())
        if (state.id === id) state.paused = true;
    },
    unpause: async (id) => {
      calls.push(`unpause ${id}`);
      if (options.failUnpause) throw new Error('would not unpause');
      for (const state of containers.values())
        if (state.id === id) state.paused = false;
    },
  };
  return { adapter, containers, calls };
}

const green = async (phase: PhaseName) => ({
  evidence: evidence(phase),
  exitCode: 0,
});

describe('stagingLedger', () => {
  it('stages only the model server', () => {
    expect(STAGED_SERVICES).toEqual(['ollama']);
  });

  it('unpauses a pause this owner issued, on the container it pinned', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama'); // this owner pauses the pinned container
    const result = await ledger.restore();
    expect(calls).toEqual([`pause ${OLLAMA_ID}`, `unpause ${OLLAMA_ID}`]);
    expect(containers.get('ollama')!.paused).toBe(false);
    expect(result).toEqual({
      adapter: 'production',
      restored: ['ollama'],
      failures: [],
    });
  });

  it('never unpauses a service the operator had paused', async () => {
    const { adapter, containers, calls } = fakeDocker({
      containers: { ollama: { id: OLLAMA_ID, paused: true } },
    });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    const result = await ledger.restore();
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect(result.restored).toEqual([]);
    expect(result.failures).toEqual([]);
  });

  it('changes nothing when this attempt paused nothing', async () => {
    const { adapter, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    expect((await ledger.restore()).restored).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('an external pause during a run that issued no pause is left alone and reported', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    containers.get('ollama')!.paused = true; // someone else paused it
    const result = await ledger.restore();
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect(result.restored).toEqual([]);
    expect(result.failures.join('\n')).toMatch(
      /ollama is paused but this release did not pause it; left alone/,
    );
  });

  it('resume unpauses only the pause this owner issued, by the pinned ID', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    await ledger.resume('ollama');
    expect(calls).toEqual([`pause ${OLLAMA_ID}`, `unpause ${OLLAMA_ID}`]);
    expect(containers.get('ollama')!.paused).toBe(false);
    expect((await ledger.restore()).restored).toEqual([]);
    expect(calls).toHaveLength(2); // nothing left to undo twice
  });

  it('resume never undoes an external pause, before or during the run', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    containers.get('ollama')!.paused = true; // someone else paused it
    await expect(ledger.resume('ollama')).rejects.toThrow(
      /ollama was not paused by this release/,
    );
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
  });

  it('resume refuses a container replaced since the pause and unpauses nothing', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    containers.set('ollama', { id: REPLACEMENT_ID, paused: true });
    await expect(ledger.resume('ollama')).rejects.toThrow(/was replaced/);
    expect(calls).toEqual([`pause ${OLLAMA_ID}`]);
  });

  it('a resume whose unpause failed keeps the pause owned for cleanup', async () => {
    const { adapter, containers, calls } = fakeDocker({ failUnpause: true });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    await expect(ledger.resume('ollama')).rejects.toThrow(/would not unpause/);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect((await ledger.restore()).failures.join(' ')).toMatch(
      /would not unpause/,
    );
    expect(calls).toEqual([
      `pause ${OLLAMA_ID}`,
      `unpause ${OLLAMA_ID}`,
      `unpause ${OLLAMA_ID}`,
    ]);
  });

  it('records a pause only once the pause succeeded', async () => {
    const { adapter, containers, calls } = fakeDocker({ failPause: true });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await expect(ledger.pause('ollama')).rejects.toThrow(/would not pause/);
    containers.get('ollama')!.paused = true; // an external pause afterwards
    const result = await ledger.restore();
    expect(calls).toEqual([`pause ${OLLAMA_ID}`]);
    expect(result.restored).toEqual([]);
  });

  it('refuses to pause a service that was already paused, or is not staged, or before begin', async () => {
    const paused = fakeDocker({
      containers: { ollama: { id: OLLAMA_ID, paused: true } },
    });
    const ledger = stagingLedger(paused.adapter, STAGED_SERVICES);
    await expect(ledger.pause('ollama')).rejects.toThrow(/before begin/);
    await ledger.begin();
    await expect(ledger.pause('ollama')).rejects.toThrow(/already paused/);
    await expect(ledger.pause('website')).rejects.toThrow(/not staged/);
    expect(paused.calls).toEqual([]);
  });

  it('refuses to pause a container that was replaced since it was pinned', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    containers.set('ollama', { id: REPLACEMENT_ID, paused: false });
    await expect(ledger.pause('ollama')).rejects.toThrow(/was replaced/);
    expect(calls).toEqual([]);
  });

  it('an owned pause on a container that was then replaced leaves the replacement alone', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    containers.set('ollama', { id: REPLACEMENT_ID, paused: true });
    const result = await ledger.restore();
    expect(calls).toEqual([`pause ${OLLAMA_ID}`]);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect(result.failures.join('\n')).toMatch(/ollama was replaced/);
  });

  it('an owned pause that something else already resumed is not unpaused again', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    containers.get('ollama')!.paused = false;
    const result = await ledger.restore();
    expect(calls).toEqual([`pause ${OLLAMA_ID}`]);
    expect(result).toEqual({
      adapter: 'production',
      restored: [],
      failures: [],
    });
  });

  it('leaves a container that was replaced during the run alone, and says so', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    containers.set('ollama', { id: REPLACEMENT_ID, paused: true });
    const result = await ledger.restore();
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect(result.failures.join('\n')).toMatch(
      /ollama was replaced during the run/,
    );
  });

  it('says so when a recorded container has gone', async () => {
    const { adapter, containers } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    containers.delete('ollama');
    expect((await ledger.restore()).failures.join()).toMatch(
      /ollama is no longer there/,
    );
  });

  it('a remote-model run stages nothing and never touches a local Ollama', async () => {
    const { adapter, calls } = fakeDocker({
      containers: { ollama: { id: OLLAMA_ID, paused: true } },
    });
    const ledger = stagingLedger(adapter, []);
    await ledger.begin();
    await expect(ledger.pause('ollama')).rejects.toThrow(/not staged/);
    const result = await ledger.restore();
    expect(calls).toEqual([]);
    expect(result).toEqual({
      adapter: 'production',
      restored: [],
      failures: [],
    });
  });

  it('refuses a project that does not serve the tested origin, and touches nothing', async () => {
    const { adapter, containers, calls } = fakeDocker({ wrongProject: true });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await expect(ledger.begin()).rejects.toThrow(/does not publish/);
    containers.get('ollama')!.paused = true; // someone else's pause
    const result = await ledger.restore();
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect(result.restored).toEqual([]);
  });

  it('checks the project again at cleanup, not only at the start', async () => {
    let serving = true;
    const { adapter, calls } = fakeDocker();
    const checked: DockerAdapter = {
      ...adapter,
      verifyTarget: async () => {
        if (!serving)
          throw new Error('the project no longer serves the origin');
      },
    };
    const ledger = stagingLedger(checked, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    serving = false;
    const result = await ledger.restore();
    expect(calls).toEqual([`pause ${OLLAMA_ID}`]);
    expect(result.failures.join()).toMatch(/no longer serves/);
  });

  it('does nothing when it never recorded anything', async () => {
    const { adapter, containers, calls } = fakeDocker();
    containers.get('ollama')!.paused = true;
    const result = await stagingLedger(adapter, STAGED_SERVICES).restore();
    expect(calls).toEqual([]);
    expect(result.restored).toEqual([]);
  });

  it('says so when an unpause fails', async () => {
    const { adapter } = fakeDocker({ failUnpause: true });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    const result = await ledger.restore();
    expect(result.failures).toEqual(['ollama would not unpause']);
    expect(result.restored).toEqual([]);
  });

  it('says so when the container state cannot be read', async () => {
    const { adapter } = fakeDocker();
    let running = true;
    const broken: DockerAdapter = {
      ...adapter,
      inspect: async (service) => {
        if (running) return adapter.inspect(service);
        throw new Error('docker is not running');
      },
    };
    const ledger = stagingLedger(broken, STAGED_SERVICES);
    await ledger.begin();
    running = false;
    expect((await ledger.restore()).failures.join()).toMatch(
      /docker is not running/,
    );
  });

  it('can be restored again after a restore without undoing anything twice', async () => {
    const { adapter, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await ledger.begin();
    await ledger.pause('ollama');
    await ledger.restore();
    await ledger.restore();
    expect(calls).toEqual([`pause ${OLLAMA_ID}`, `unpause ${OLLAMA_ID}`]);
  });
});

describe('composeAdapter', () => {
  const PUBLISHED = '127.0.0.1:8080\n';
  const SERVICES = 'website\nask\nollama\n';
  /** A fake docker CLI that answers by the leading compose subcommand. */
  function fakeCli(answers: Record<string, string>) {
    const calls: string[][] = [];
    const exec = async (args: string[]) => {
      calls.push(args);
      const key = Object.keys(answers).find((name) =>
        args.join(' ').includes(name),
      );
      return { stdout: key ? answers[key] : '' };
    };
    return { calls, exec };
  }
  const prefix = ['compose', '-p', PROJECT, '-f', COMPOSE_FILE];

  it('verifies the project publishes the tested origin and has the services', async () => {
    const { calls, exec } = fakeCli({
      'port website 80': PUBLISHED,
      'config --services': SERVICES,
    });
    const adapter = composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN);
    expect(adapter.kind).toBe('production');
    await expect(adapter.verifyTarget()).resolves.toBeUndefined();
    expect(calls).toEqual([
      [...prefix, 'port', 'website', '80'],
      [...prefix, 'config', '--services'],
    ]);
  });

  it('refuses a project that publishes another port', async () => {
    const { exec } = fakeCli({
      'port website 80': '127.0.0.1:9999\n',
      'config --services': SERVICES,
    });
    await expect(
      composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN).verifyTarget(),
    ).rejects.toThrow(/does not publish http:\/\/127.0.0.1:8080/);
  });

  it('refuses a project that lacks the model server', async () => {
    const { exec } = fakeCli({
      'port website 80': PUBLISHED,
      'config --services': 'website\nask\n',
    });
    await expect(
      composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN).verifyTarget(),
    ).rejects.toThrow(/does not publish/);
  });

  it('reads the exact container ID and whether it is paused', async () => {
    const { calls, exec } = fakeCli({
      '--status paused': OLLAMA_ID + '\n',
      'ps -q ollama': OLLAMA_ID + '\n',
    });
    const adapter = composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN);
    expect(await adapter.inspect('ollama')).toEqual({
      id: OLLAMA_ID,
      paused: true,
    });
    expect(calls[0]).toEqual([...prefix, 'ps', '-q', 'ollama']);
    expect(calls[1]).toEqual([
      ...prefix,
      'ps',
      '-q',
      '--status',
      'paused',
      'ollama',
    ]);
  });

  it('reports a service with no container as absent', async () => {
    const { exec } = fakeCli({});
    expect(
      await composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN).inspect(
        'ollama',
      ),
    ).toBeNull();
  });

  it('pauses by container ID, never by service name', async () => {
    const { calls, exec } = fakeCli({});
    await composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN).pause(OLLAMA_ID);
    expect(calls).toEqual([['pause', OLLAMA_ID]]);
  });

  it('unpauses by container ID, never by service name', async () => {
    const { calls, exec } = fakeCli({});
    await composeAdapter(exec, PROJECT, COMPOSE_FILE, ORIGIN).unpause(
      OLLAMA_ID,
    );
    expect(calls).toEqual([['unpause', OLLAMA_ID]]);
  });
});

describe('the release owns cleanup', () => {
  it('unpauses after a phase that was interrupted mid-outage', async () => {
    const { adapter, containers } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      prepare: () => ledger.begin(),
      cleanup: () => ledger.restore(),
      runPhase: async (phase) => {
        if (phase === 'recovery') {
          await ledger.pause('ollama'); // the owner paused it, then the child died
          throw new Error('the recovery child was interrupted');
        }
        return green(phase);
      },
    });
    expect(containers.get('ollama')!.paused).toBe(false);
    expect(receipt.releasable).toBe(false);
    expect(receipt.cleanup?.restored).toEqual(['ollama']);
  });

  it('an external pause mid-run blocks the release and is never undone', async () => {
    const { adapter, containers, calls } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      prepare: () => ledger.begin(),
      cleanup: () => ledger.restore(),
      runPhase: async (phase) => {
        containers.get('ollama')!.paused = true; // not this release
        return green(phase);
      },
    });
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers.join('\n')).toMatch(/did not pause it; left alone/);
  });

  it('does not unpause an operator-paused service when route setup fails', async () => {
    const { adapter, containers, calls } = fakeDocker({
      containers: { ollama: { id: OLLAMA_ID, paused: true } },
    });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    await runRelease({
      attemptId: ATTEMPT,
      prepare: () => ledger.begin(),
      startRoute: async () => {
        throw new Error('port in use');
      },
      cleanup: () => ledger.restore(),
      runPhase: green,
    });
    expect(calls).toEqual([]);
    expect(containers.get('ollama')!.paused).toBe(true);
  });

  it('records before the route and the phases start', async () => {
    const order: string[] = [];
    await runRelease({
      attemptId: ATTEMPT,
      prepare: async () => void order.push('prepare'),
      startRoute: async () => {
        order.push('route');
        return undefined;
      },
      runPhase: async (phase) => {
        order.push(phase);
        return green(phase);
      },
    });
    expect(order).toEqual(['prepare', 'route', 'gate', 'recovery']);
  });

  it('a preparation that fails blocks the release and still cleans up', async () => {
    const order: string[] = [];
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      prepare: async () => {
        throw new Error('docker is not running');
      },
      cleanup: async () => {
        order.push('cleanup');
        return { adapter: 'production', restored: [], failures: [] };
      },
      runPhase: async (phase) => {
        order.push(phase);
        return green(phase);
      },
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'cleanup failed: could not record the Docker state: docker is not running',
    );
    expect(order).toEqual(['cleanup']);
  });

  it('releases a clean run cleaned by a production adapter', async () => {
    const { adapter } = fakeDocker();
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      prepare: () => ledger.begin(),
      cleanup: () => ledger.restore(),
      runPhase: green,
    });
    expect(receipt.blockers).toEqual([]);
    expect(receipt.releasable).toBe(true);
  });

  it('a diagnostic Docker adapter can never qualify as production evidence', async () => {
    const { adapter } = fakeDocker({ kind: 'diagnostic' });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      prepare: () => ledger.begin(),
      cleanup: () => ledger.restore(),
      runPhase: green,
    });
    expect(receipt.releasable).toBe(false);
    expect(receipt.blockers).toContain(
      'a diagnostic Docker adapter cannot qualify as production evidence',
    );
  });

  it('a cleanup that fails blocks an otherwise green run', async () => {
    const { adapter } = fakeDocker({ failUnpause: true });
    const ledger = stagingLedger(adapter, STAGED_SERVICES);
    const receipt = await runRelease({
      attemptId: ATTEMPT,
      prepare: () => ledger.begin(),
      cleanup: () => ledger.restore(),
      runPhase: async (phase) => {
        await ledger.pause('ollama');
        return green(phase);
      },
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
