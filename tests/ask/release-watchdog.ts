// A bounded lifetime for one evaluator child. The release (the parent) owns the
// child: past its lifetime it asks it to end, then forces it, and finally gives
// the child up so the attempt can still clean up and publish. Node built-ins
// only.
import type { ChildProcess } from 'node:child_process';

/** Escalations after the lifetime: polite kill, forced kill, abandon. */
const ABANDON_AFTER_GRACES = 2;

export interface Lifetime {
  lifetimeMs: number;
  killGraceMs: number;
}

/**
 * Starts the watchdog for `child`. `expired()` says whether the lifetime ran
 * out; `onAbandon` runs when the child ignored both kills.
 */
export function superviseChild(
  child: ChildProcess,
  { lifetimeMs, killGraceMs }: Lifetime,
  onAbandon: () => void,
) {
  let expired = false;
  const timers: NodeJS.Timeout[] = [];
  const stop = () => {
    for (const timer of timers.splice(0)) clearTimeout(timer);
  };
  child.once('close', stop);
  timers.push(
    setTimeout(() => {
      expired = true;
      child.kill('SIGTERM');
      timers.push(setTimeout(() => child.kill('SIGKILL'), killGraceMs));
      timers.push(setTimeout(onAbandon, ABANDON_AFTER_GRACES * killGraceMs));
    }, lifetimeMs),
  );
  return { expired: () => expired, stop };
}
