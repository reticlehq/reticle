/**
 * The one browser a slot of the pool holds: how it is launched, how it is let go, and how the pool
 * knows that it broke.
 *
 * A crashed headless browser can stay connected, so the pool kept it and every retry failed against
 * it (#2276). The pool now closes it and tries one time more. A second crash is refused in words
 * that name the next step.
 */

import { LEASE_CLOSE_TIMEOUT_MS } from '@reticlehq/core';
import { settledWithin } from './bounded-close.js';
import type { PooledBrowser } from './pool-contract.js';
import { NO_HEADED_BROWSER, type BrowserSlot } from './pool-lease.js';

/** The connected browser of `slot`, launched when it has none. */
export async function browserOf(
  slot: BrowserSlot,
  onCrash: (crashed: PooledBrowser) => void,
): Promise<PooledBrowser> {
  if (slot.browser !== undefined && slot.browser.isConnected()) {
    return slot.browser;
  }
  const launch = slot.launch;
  if (launch === undefined) {
    throw new Error(NO_HEADED_BROWSER);
  }
  // De-dupe concurrent launches: the first acquire to find no browser starts one; the rest await it.
  if (slot.launching === undefined) {
    // The in-flight promise MUST be cleared on failure as well as success. It used to be cleared only
    // in the success callback, so the first failed launch — Chromium not downloaded, a transient
    // EAGAIN — left a permanently rejected promise here, and every subsequent acquire for the daemon's
    // lifetime re-returned that same stale rejection. Running `npx playwright install` did not help;
    // only restarting the daemon did. A retry must be allowed to actually retry.
    slot.launching = launch()
      .then((b) => {
        b.onDisconnected(() => onCrash(b));
        slot.browser = b;
        return b;
      })
      .finally(() => {
        slot.launching = undefined;
      });
  }
  return slot.launching;
}

/** Forget `browser` and close it, so the next acquire launches a new one. */
export async function dropBrowser(slot: BrowserSlot, browser: PooledBrowser): Promise<void> {
  // Its disconnect handler may have cleared the slot, or a newer browser may hold it.
  if (slot.browser !== browser) {
    return;
  }
  slot.browser = undefined;
  await settledWithin(browser.close(), LEASE_CLOSE_TIMEOUT_MS);
}

/** Playwright's words for a renderer that died, and for a browser that is gone. */
const BROWSER_GONE =
  /target crashed|(?:page|context|browser) has been closed|browser has disconnected/i;
const HEADLESS_CRASHED = 'the headless browser crashed two times while it opened a tab';
const TRY_HEADED =
  'Next step: acquire again with headed: true, which uses a browser with a window.';

/** The second crash in a row. Its message is for the caller as it is. */
export class HeadlessBrowserCrashedError extends Error {
  constructor(cause: unknown, headedAvailable: boolean) {
    // The first line only: the rest is Playwright's call log.
    const [reason] = (cause instanceof Error ? cause.message : String(cause)).split('\n');
    const said = `${HEADLESS_CRASHED} (${String(reason)}).`;
    super(headedAvailable ? `${said} ${TRY_HEADED}` : said, { cause });
    this.name = 'HeadlessBrowserCrashedError';
  }
}

/** Whether `error` says that the tab or its browser died. */
export function isBrowserCrash(error: unknown): boolean {
  return BROWSER_GONE.test(error instanceof Error ? error.message : String(error));
}
