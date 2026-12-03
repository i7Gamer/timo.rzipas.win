// The parent release process owns Docker cleanup, and it undoes only what it
// itself did. After verifying the Compose project serves the tested origin, it
// pins each staged container's exact ID. Only a pause this owner issued, by that
// ID, and that succeeded, is recorded; cleanup compensates exactly that. A
// container paused by anyone else (before or during the run) is reported and
// left alone, as is a replacement container or another project's service.
import { publishedPortMatches } from './gate.ts';
import type { CleanupRecord } from './receipt.ts';
import { composeServices } from './remote-ollama.ts';

/** Services the evaluator pauses during the outage; nothing else is touched. */
export const STAGED_SERVICES = ['ollama'];
const SITE_SERVICE = 'website';
const SITE_CONTAINER_PORT = '80';

export interface ContainerState {
  /** The exact container ID. */
  id: string;
  paused: boolean;
}

export interface DockerAdapter {
  /** A diagnostic adapter is never production evidence. */
  kind: CleanupRecord['adapter'];
  /** Throws unless the project serves the tested origin with its services. */
  verifyTarget(): Promise<void>;
  /** The service's container, or null when it has none. */
  inspect(service: string): Promise<ContainerState | null>;
  pause(containerId: string): Promise<void>;
  unpause(containerId: string): Promise<void>;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** What this attempt may undo, and the means to do it. */
export interface StagingLedger {
  /** Verifies the target, then records the staged containers. Throws. */
  begin(): Promise<void>;
  /** Pauses the pinned container by ID and records it once that succeeded. */
  pause(service: string): Promise<void>;
  /** Unpauses a pause this owner issued, by the pinned ID; refuses any other. */
  resume(service: string): Promise<void>;
  /** Undoes only this owner's own pauses; reports everything it did not. */
  restore(): Promise<CleanupRecord>;
}

/**
 * `staged` is what this run may pause: the local model server for a Compose
 * pause, nothing for a remote model reached through a proxy.
 */
export function stagingLedger(
  adapter: DockerAdapter,
  staged: readonly string[],
): StagingLedger {
  const recorded = new Map<string, ContainerState | null>();
  /** Pauses this owner issued successfully: service to pinned container ID. */
  const owned = new Map<string, string>();
  let began = false;
  return {
    async begin() {
      if (!staged.length) return;
      await adapter.verifyTarget();
      for (const service of staged)
        recorded.set(service, await adapter.inspect(service));
      began = true;
    },
    async pause(service) {
      if (!staged.includes(service))
        throw new Error(`${service} is not staged`);
      if (!began) throw new Error(`${service} cannot be paused before begin`);
      const before = recorded.get(service);
      if (!before) throw new Error(`${service} has no container to pause`);
      if (before.paused) throw new Error(`${service} was already paused`);
      const now = await adapter.inspect(service);
      if (!now || now.id !== before.id)
        throw new Error(`${service} was replaced since it was pinned`);
      await adapter.pause(before.id);
      owned.set(service, before.id);
    },
    async resume(service) {
      const ownedId = owned.get(service);
      if (!ownedId)
        throw new Error(`${service} was not paused by this release`);
      const now = await adapter.inspect(service);
      if (!now || now.id !== ownedId)
        throw new Error(`${service} was replaced since it was paused`);
      await adapter.unpause(ownedId);
      owned.delete(service);
    },
    async restore() {
      const result: CleanupRecord = {
        adapter: adapter.kind,
        restored: [],
        failures: [],
      };
      if (!began) return result;
      try {
        await adapter.verifyTarget();
      } catch (error) {
        result.failures.push(`refusing to touch Docker: ${message(error)}`);
        return result;
      }
      for (const [service, before] of recorded) {
        try {
          const now = await adapter.inspect(service);
          const ownedId = owned.get(service);
          if (!before) continue; // there was nothing of ours to undo
          if (!now) {
            result.failures.push(`${service} is no longer there`);
          } else if (now.id !== before.id) {
            result.failures.push(
              `${service} was replaced during the run; leaving ${now.id} alone`,
            );
          } else if (now.paused && ownedId === now.id) {
            await adapter.unpause(ownedId);
            owned.delete(service);
            result.restored.push(service);
          } else if (now.paused && !before.paused) {
            result.failures.push(
              `${service} is paused but this release did not pause it; left alone`,
            );
          }
        } catch (error) {
          result.failures.push(`${service} ${message(error)}`);
        }
      }
      return result;
    },
  };
}

/** The production adapter: `docker` through the evaluated Compose project. */
export function composeAdapter(
  exec: (args: string[]) => Promise<{ stdout: string }>,
  project: string,
  composeFile: string,
  origin: string,
): DockerAdapter {
  const prefix = ['compose', '-p', project, '-f', composeFile];
  const out = async (args: string[]) => (await exec(args)).stdout.trim();
  return {
    kind: 'production',
    verifyTarget: async () => {
      const published = await out([
        ...prefix,
        'port',
        SITE_SERVICE,
        SITE_CONTAINER_PORT,
      ]);
      const services = (await out([...prefix, 'config', '--services'])).split(
        /\s+/,
      );
      const complete = composeServices({ remote: false }).every((service) =>
        services.includes(service),
      );
      if (!publishedPortMatches(published, origin) || !complete)
        throw new Error(
          `Compose project ${project} does not publish ${origin}`,
        );
    },
    inspect: async (service) => {
      const id = (await out([...prefix, 'ps', '-q', service])).split(/\s+/)[0];
      if (!id) return null;
      const paused = await out([
        ...prefix,
        'ps',
        '-q',
        '--status',
        'paused',
        service,
      ]);
      return { id, paused: paused.split(/\s+/).includes(id) };
    },
    pause: async (containerId) => {
      await exec(['pause', containerId]);
    },
    unpause: async (containerId) => {
      await exec(['unpause', containerId]);
    },
  };
}
