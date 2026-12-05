// /health must say which ranker the gateway uses now. A ranker that was not
// ready at startup stays wired, and a later corpus check may switch it off for
// good; a release run measured against the earlier answer would be certifying
// a gateway that no longer ranks.
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGateway } from '../../../services/ask/server.ts';
import { connectRanker } from '../../../services/ask/ranker-url.ts';
import {
  healthMismatches,
  type RunIdentity,
} from '../../../tests/ask/run-identity';
import { corpusVersion } from './version';

const SERVICE = 'http://ask-ranker:4515';
const SHA = 'c'.repeat(40);
const RELEASE_MS = 6000;
const fresh = { corpusVersion, ids: [] };
const stale = { corpusVersion: 'old-corpus', ids: [] };

describe('gateway health follows the ranker connection', () => {
  let gateway: Server | undefined;
  afterEach(async () => {
    await new Promise((resolve) =>
      gateway ? gateway.close(resolve) : resolve(0),
    );
    gateway = undefined;
    vi.unstubAllEnvs();
  });

  const start = async (
    rank: Parameters<typeof connectRanker>[0],
    hold = false,
  ) => {
    vi.stubEnv('ASK_GIT_SHA', SHA);
    let release = () => {};
    const retryGate = hold
      ? new Promise<void>((resolve) => (release = resolve))
      : Promise.resolve();
    const connection = await connectRanker(
      rank,
      { log: vi.fn(), error: vi.fn() },
      { sleep: () => retryGate },
    );
    gateway = createGateway({
      local: false,
      rank: connection.rank,
      selectorTimeout: RELEASE_MS,
      profile: 'container',
      rankerInfo: {
        kind: 'service',
        address: SERVICE,
        active: connection.active,
      },
    });
    await new Promise<void>((resolve) =>
      gateway!.listen(0, '127.0.0.1', resolve),
    );
    const address = gateway.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    return {
      connection,
      release,
      read: async () =>
        (await fetch(`http://127.0.0.1:${port}/api/ask/health`)).json(),
    };
  };

  /** What a release run through this ranker service expects of the gateway. */
  const expected = (health: Record<string, unknown>): RunIdentity => ({
    commit: SHA,
    modelRuntime: String(health.modelRuntime),
    modelAlias: String(health.modelAlias),
    corpusVersion,
    selectorTimeoutMs: RELEASE_MS,
    profile: 'container',
    ranker: 'service',
    rankerAddress: SERVICE,
  });

  it('is accepted while the ranker is wired, and refused once it is switched off', async () => {
    // Not ready at startup (wired), then a retry finds another catalogue.
    const rank = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(stale);
    const { connection, read, release } = await start(rank, true);
    const before = (await read()) as Record<string, unknown>;
    expect(before).toMatchObject({ ranker: 'service', rankerAddress: SERVICE });
    expect(healthMismatches(expected(before), before)).toEqual([]);

    release();
    await connection.settled;
    const after = (await read()) as Record<string, unknown>;
    expect(after).toMatchObject({ ranker: 'none', rankerAddress: 'none' });
    expect(healthMismatches(expected(before), after)).toEqual([
      'ranker differs: run service, gateway none',
      `ranker address differs: run ${SERVICE}, gateway none`,
    ]);
  });

  it('keeps reporting the service for a ranker that is only unreachable', async () => {
    const { connection, read } = await start(async () => null);
    await connection.settled;
    expect(await read()).toMatchObject({ ranker: 'service' });
  });

  it('reports no ranker when the corpus is refused at startup', async () => {
    const { read } = await start(async () => stale);
    expect(await read()).toMatchObject({
      ranker: 'none',
      rankerAddress: 'none',
    });
  });

  it('keeps the service after a ranker recovers with the current corpus', async () => {
    const rank = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(fresh);
    const { connection, read, release } = await start(rank, true);
    release();
    await connection.settled;
    expect(await read()).toMatchObject({ ranker: 'service' });
  });
});
