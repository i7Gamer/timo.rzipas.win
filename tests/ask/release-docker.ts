// The parent release process owns Docker cleanup: whatever a phase child
// staged (a paused model server for the outage) is restored here, after the
// child has ended, however it ended.
import type { CleanupRecord } from './receipt.ts';

/** Services the evaluator pauses during the outage; nothing else is touched. */
export const STAGED_SERVICES = ['ollama'];

export interface DockerAdapter {
  /** A diagnostic adapter is never production evidence. */
  kind: CleanupRecord['adapter'];
  pausedServices(): Promise<string[]>;
  unpause(service: string): Promise<void>;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Unpauses the staged services that are paused, and reports what happened. */
export async function restoreStagedServices(
  adapter: DockerAdapter,
): Promise<CleanupRecord> {
  const result: CleanupRecord = {
    adapter: adapter.kind,
    restored: [],
    failures: [],
  };
  let paused: string[];
  try {
    paused = await adapter.pausedServices();
  } catch (error) {
    result.failures.push(
      `could not read the paused services: ${message(error)}`,
    );
    return result;
  }
  for (const service of paused.filter((name) =>
    STAGED_SERVICES.includes(name),
  )) {
    try {
      await adapter.unpause(service);
      result.restored.push(service);
    } catch (error) {
      result.failures.push(message(error));
    }
  }
  return result;
}

/** The production adapter: `docker` through the evaluated Compose project. */
export function composeAdapter(
  exec: (args: string[]) => Promise<{ stdout: string }>,
  project: string,
  composeFile: string,
): DockerAdapter {
  const prefix = ['compose', '-p', project, '-f', composeFile];
  return {
    kind: 'production',
    pausedServices: async () =>
      (await exec([...prefix, 'ps', '--status', 'paused', '--services'])).stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    unpause: async (service) => {
      await exec([...prefix, 'unpause', service]);
    },
  };
}
