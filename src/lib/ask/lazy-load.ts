/**
 * Runs `load` the first time the disclosure is open, and never again. A load
 * that fails leaves the page as it was: the static examples stay usable.
 */
export function loadOnFirstOpen(
  details: HTMLDetailsElement,
  load: () => Promise<unknown>,
) {
  let started = false;
  const start = () => {
    if (started || !details.open) return;
    started = true;
    details.removeEventListener('toggle', start);
    load().catch(() => {});
  };
  details.addEventListener('toggle', start);
  start();
}
