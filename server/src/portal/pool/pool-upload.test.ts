/**
 * Setting files on a leased page's resolved `<input type="file">` (#1556).
 *
 * A lease is a real Playwright page, so files can go straight to the input through `setInputFiles`
 * without crossing the bridge WebSocket frame cap (~576 KiB). A page without `setInputFiles`
 * reports absence rather than claiming the file landed.
 */
import { describe, expect, it, vi } from 'vitest';
import { UPLOAD_LEASE_TARGET_ATTR } from '@reticlehq/core';
import { BrowserPool, type Launcher, type PooledPage } from './browser-pool.js';
import type { PooledUploadPayload } from './pool-contract.js';
import { setMarkedInputFiles, type MarkedInputPage } from './pool-upload.js';

const launcher = (page: Partial<Record<keyof PooledPage, unknown>> = {}): Launcher => {
  const full = {
    goto: () => Promise.resolve(),
    close: () => Promise.resolve(),
    onCrash: () => undefined,
    setInputFiles: () => Promise.resolve(),
    ...page,
  } as PooledPage;
  return () =>
    Promise.resolve({
      newContext: () =>
        Promise.resolve({
          newPage: () => Promise.resolve(full),
          close: () => Promise.resolve(),
        }),
      close: () => Promise.resolve(),
      onDisconnected: (): void => undefined,
      isConnected: (): boolean => true,
    });
};

let seq = 0;
const ids = (): string => `lease-up-${String((seq += 1))}`;

const poolWith = (page?: Partial<Record<keyof PooledPage, unknown>>): BrowserPool =>
  new BrowserPool(launcher(page), { maxContexts: 2, genSessionId: ids });

describe('uploading on a lease', () => {
  it('forwards the marker and files to the leased page and touches the lease', async () => {
    const setInputFiles = vi.fn(() => Promise.resolve());
    let now = 1000;
    const pool = new BrowserPool(launcher({ setInputFiles }), {
      maxContexts: 2,
      genSessionId: ids,
      now: () => now,
      leaseTtlMs: 500,
    });
    const lease = await pool.acquire('http://app.test/');
    expect(pool.hasFileUpload(lease.sessionId)).toBe(true);

    now += 400;
    const files: PooledUploadPayload = ['/project/fixtures/clip.mp4'];
    expect(await pool.uploadLease(lease.sessionId, 'u-1', files)).toBe(true);
    expect(setInputFiles).toHaveBeenCalledWith('u-1', files);

    now += 400;
    expect(await pool.sweepExpired()).toEqual([]);
    await pool.shutdown();
  });

  it('answers false for a non-lease or a page without setInputFiles', async () => {
    const pool = poolWith({ setInputFiles: undefined });
    const lease = await pool.acquire('http://app.test/');
    expect(pool.hasFileUpload('sdk-only-tab')).toBe(false);
    expect(pool.hasFileUpload(lease.sessionId)).toBe(false);
    expect(await pool.uploadLease('sdk-only-tab', 'u-1', ['/x.bin'])).toBe(false);
    expect(await pool.uploadLease(lease.sessionId, 'u-1', ['/x.bin'])).toBe(false);
    await pool.shutdown();
  });
});

describe('setMarkedInputFiles', () => {
  function fakeMarkedPage(
    count: number,
    onSet?: (files: PooledUploadPayload) => Promise<void>,
  ): { page: MarkedInputPage; selectors: string[]; cleanedAttrs: string[] } {
    const selectors: string[] = [];
    const cleanedAttrs: string[] = [];
    const page: MarkedInputPage = {
      locator: (selector) => {
        selectors.push(selector);
        return {
          count: () => Promise.resolve(count),
          setInputFiles: (files) => (onSet === undefined ? Promise.resolve() : onSet(files)),
          evaluateAll: (_fn, attr) => {
            cleanedAttrs.push(attr);
            return Promise.resolve();
          },
        };
      },
    };
    return { page, selectors, cleanedAttrs };
  }

  it('sets files when exactly one element carries the marker and cleans the attribute', async () => {
    const received: PooledUploadPayload[] = [];
    const { page, selectors, cleanedAttrs } = fakeMarkedPage(1, (files) => {
      received.push(files);
      return Promise.resolve();
    });

    await setMarkedInputFiles(page, 'u-42', ['/fixtures/big.pdf']);

    expect(selectors).toEqual([`[${UPLOAD_LEASE_TARGET_ATTR}="u-42"]`]);
    expect(received).toEqual([['/fixtures/big.pdf']]);
    expect(cleanedAttrs).toEqual([UPLOAD_LEASE_TARGET_ATTR]);
  });

  it('refuses when zero or multiple elements match and still cleans up', async () => {
    const onSet = vi.fn(() => Promise.resolve());
    const zero = fakeMarkedPage(0, onSet);
    await expect(setMarkedInputFiles(zero.page, 'u-0', ['/a.bin'])).rejects.toThrow(/matched 0/);
    expect(onSet).not.toHaveBeenCalled();

    const many = fakeMarkedPage(2, onSet);
    await expect(setMarkedInputFiles(many.page, 'u-2', ['/a.bin'])).rejects.toThrow(/matched 2/);
    expect(onSet).not.toHaveBeenCalled();
    expect(many.cleanedAttrs).toEqual([UPLOAD_LEASE_TARGET_ATTR]);
  });

  it('removes the marker attribute even when setInputFiles rejects', async () => {
    const failing = fakeMarkedPage(1, () => Promise.reject(new Error('disk full')));
    await expect(setMarkedInputFiles(failing.page, 'u-err', ['/a.bin'])).rejects.toThrow(
      'disk full',
    );
    expect(failing.cleanedAttrs).toEqual([UPLOAD_LEASE_TARGET_ATTR]);
  });
});
