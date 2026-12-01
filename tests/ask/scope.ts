// One cleanup scope for everything the evaluator acquires (proxy, listener,
// process): closed in reverse order on success, refusal, timeout or error.

/** Resources closed together; closing twice is a no-op. */
export class CleanupScope {
  private readonly closers: (() => void | Promise<void>)[] = [];
  private closed = false;

  /** Registers `resource` for closing and returns it. */
  add<T>(resource: T, close: (resource: T) => void | Promise<void>): T {
    this.closers.push(() => close(resource));
    return resource;
  }

  /** Closes in reverse order; every closer runs, then all failures are thrown. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    const failures: unknown[] = [];
    for (const close of this.closers.reverse()) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(
        failures,
        failures
          .map((error) =>
            error instanceof Error ? error.message : String(error),
          )
          .join('; '),
      );
  }
}

/**
 * Runs `work` with a scope and always closes it. A failure of `work` wins over
 * a close failure; after a success a close failure is thrown.
 */
export async function withCleanupScope<T>(
  work: (scope: CleanupScope) => Promise<T>,
): Promise<T> {
  const scope = new CleanupScope();
  let result: T;
  try {
    result = await work(scope);
  } catch (error) {
    await scope.close().catch(() => undefined);
    throw error;
  }
  await scope.close();
  return result;
}
