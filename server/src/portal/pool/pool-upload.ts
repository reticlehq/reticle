/**
 * Native `<input type="file">` delivery on a leased page (#1556).
 *
 * The browser SDK resolves the target ref (including a dropzone button or a label inside an open
 * shadow root) to its `<input type="file">` and stamps `UPLOAD_LEASE_TARGET_ATTR` with a one-shot
 * marker. Playwright then hands the file straight to that input, bypassing the bridge frame cap,
 * and removes the marker attribute on every exit.
 */
import { UPLOAD_LEASE_TARGET_ATTR } from '@reticlehq/core';
import type { PooledUploadPayload } from './pool-contract.js';
import type { ActiveLease } from './pool-lease.js';

/** Prefix for one-shot DOM marker values stamped during leased-tab file uploads (#1556). */
export const UPLOAD_MARKER_PREFIX = 'reticle-up-';

export interface MarkedInputLocator {
  count(): Promise<number>;
  setInputFiles(files: PooledUploadPayload): Promise<void>;
  evaluateAll(
    pageFunction: (
      elements: readonly { removeAttribute(name: string): void }[],
      attr: string,
    ) => void,
    attr: string,
  ): Promise<unknown>;
}

export interface MarkedInputPage {
  locator(selector: string): MarkedInputLocator;
}

/**
 * Set `files` on the single element carrying `[UPLOAD_LEASE_TARGET_ATTR=marker]`, and always clear
 * the temporary attribute afterwards.
 */
export async function setMarkedInputFiles(
  page: MarkedInputPage,
  marker: string,
  files: PooledUploadPayload,
): Promise<void> {
  const selector = `[${UPLOAD_LEASE_TARGET_ATTR}=${JSON.stringify(marker)}]`;
  const locator = page.locator(selector);
  try {
    const matched = await locator.count();
    if (1 !== matched) {
      throw new Error(
        `lease upload target marker matched ${String(matched)} elements (expected 1)`,
      );
    }
    await locator.setInputFiles(files);
  } finally {
    await locator
      .evaluateAll((elements, attr) => {
        for (const el of elements) {
          el.removeAttribute(attr);
        }
      }, UPLOAD_LEASE_TARGET_ATTR)
      .catch(() => undefined);
  }
}

/**
 * Run `page.setInputFiles` on an active lease inside its dialog window, touching the lease first.
 * Returns `false` when the session is not a lease or its page has no native file-input capability.
 */
export async function uploadOnLease(
  lease: ActiveLease | undefined,
  marker: string,
  files: PooledUploadPayload,
  acceptConfirm: boolean,
  onTouch: () => void,
): Promise<boolean> {
  if (lease?.page.setInputFiles === undefined) {
    return false;
  }
  onTouch();
  await lease.dialogs.during(acceptConfirm, async () => {
    await lease.page.setInputFiles?.(marker, files);
  });
  return true;
}
