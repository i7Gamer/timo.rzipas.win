import { describe, expect, it, vi } from 'vitest';
import { loadOnFirstOpen } from './lazy-load';

/** A disclosure stand-in: an event target with an `open` flag. */
function disclosure(open: boolean) {
  const node = Object.assign(new EventTarget(), { open });
  const toggle = (next: boolean) => {
    node.open = next;
    node.dispatchEvent(new Event('toggle'));
  };
  return { node: node as unknown as HTMLDetailsElement, toggle };
}
const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('loadOnFirstOpen', () => {
  it('loads on the first open and never again after a success', async () => {
    const { node, toggle } = disclosure(false);
    const load = vi.fn(async () => {});
    loadOnFirstOpen(node, load);
    expect(load).not.toHaveBeenCalled();
    toggle(true);
    await flush();
    toggle(false);
    toggle(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('loads at once when already open', () => {
    const { node } = disclosure(true);
    const load = vi.fn(async () => {});
    loadOnFirstOpen(node, load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tries again on the next open after a failed load', async () => {
    const { node, toggle } = disclosure(false);
    const load = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValue(undefined);
    loadOnFirstOpen(node, load);
    toggle(true);
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    toggle(false);
    toggle(true);
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    toggle(false);
    toggle(true);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
