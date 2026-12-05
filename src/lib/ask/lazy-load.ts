/**
 * Runs `load` the first time the disclosure is open, and never again once it
 * succeeded. A load that fails leaves the page as it was (the static examples
 * stay usable) and is tried again the next time the disclosure opens.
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
    load().catch(() => {
      started = false;
      details.addEventListener('toggle', start);
    });
  };
  details.addEventListener('toggle', start);
  start();
}
