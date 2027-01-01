/**
 * A click on a lease that opened a native file picker did nothing that the agent could see:
 * headless Chromium drops a picker that nobody listens to. The lease now keeps the picker, so the
 * act can say that one opened, and an `upload` with no ref can fill it.
 */
import { describe, expect, it } from 'vitest';
import type { PooledFileChooser } from './pool-contract.js';
import { forgetHandoffs, pendingFileChooser, watchHandoffs } from './lease-page-error.js';

function pageWithChooser(): {
  page: { onFileChooser: (handler: (chooser: PooledFileChooser) => void) => void };
  open: (multiple: boolean) => PooledFileChooser & { filled: unknown[] };
} {
  let handler: ((chooser: PooledFileChooser) => void) | undefined;
  return {
    page: {
      onFileChooser: (h) => {
        handler = h;
      },
    },
    open: (multiple) => {
      const filled: unknown[] = [];
      const chooser = {
        multiple,
        filled,
        setFiles: (files: readonly unknown[]) => {
          filled.push(...files);
          return Promise.resolve();
        },
      };
      handler?.(chooser);
      return chooser;
    },
  };
}

describe('a file picker that a lease opened', () => {
  it('is kept for the lease, with when it opened', () => {
    const { page, open } = pageWithChooser();
    let now = 100;
    watchHandoffs(page, 'lease-1', () => now);
    expect(pendingFileChooser('lease-1')).toBeUndefined();
    now = 250;
    open(true);
    expect(pendingFileChooser('lease-1')).toMatchObject({ multiple: true, openedAt: 250 });
    expect(pendingFileChooser('lease-2')).toBeUndefined();
    forgetHandoffs('lease-1');
    expect(pendingFileChooser('lease-1')).toBeUndefined();
  });

  it('keeps nothing for a page that cannot report a picker', () => {
    watchHandoffs({}, 'lease-3', () => 0);
    expect(pendingFileChooser('lease-3')).toBeUndefined();
  });
});
