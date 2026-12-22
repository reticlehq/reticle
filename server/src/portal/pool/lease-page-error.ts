/**
 * What a leased page reports from outside its SDK: the throws the SDK will never see, and what the
 * page opened outside itself (a file picker). Also tells the wiring when the lease is gone.
 *
 * An app whose module graph throws during the first navigation fires its `error` event while the
 * page still has no Reticle SDK in it — the zero-install reader is only evaluated after `goto`
 * resolves — so nothing on the page records it, and a blank page reported as a bare console-error
 * count (#1966). The server's Playwright handle is attached before the navigation, so it is the
 * one witness that cannot miss the throw. This module owns that wiring for `BrowserPool`; the
 * journal that buffers and journals what arrives lives in `page-error-journal.ts`.
 */
import { RETICLE_EARLY_CAPTURE } from '@reticlehq/core';
import {
  clearConnectFailure,
  connectFailureFromPageError,
  recordConnectFailure,
  watchConnectConsole,
} from './connect-failure.js';
// Re-exported here so `browser-pool.ts` reuses its existing import and stays under the 1000-line cap.
export { clearConnectFailure } from './connect-failure.js';
import type {
  AnsweredDialog,
  DownloadedUrl,
  PooledDownload,
  PooledFileChooser,
  PooledPage,
  PooledPageError,
  PooledPopup,
} from './pool-contract.js';

/** The page-error hooks `BrowserPoolOptions` carries, forwarded here verbatim. */
export interface LeasePageErrorHooks {
  onPageError?: ((leaseId: string, error: PooledPageError) => void) | undefined;
  onLeaseClosed?: ((leaseId: string) => void) | undefined;
  /** Each native dialog the pool answered. See `BrowserPoolOptions.onDialog`. */
  onDialog?: ((leaseId: string, dialog: AnsweredDialog) => void) | undefined;
  /** Each request the lease's page turned into a download (#2649). */
  onDownload?: ((leaseId: string, download: DownloadedUrl) => void) | undefined;
}

/**
 * Install the lease's uncaught-error listener and its early console queue. Call BEFORE the first
 * navigation — the timing is the whole fix: an import-time throw lands during `goto`, and one
 * attached after it reads a broken page as healthy. Forwarded with the lease id, because the
 * session for this lease usually does not exist yet, so the sink buffers.
 */
export async function listenForPageErrors(
  page: PooledPage,
  leaseId: string,
  hooks: LeasePageErrorHooks | undefined,
): Promise<void> {
  page.onPageError?.((error) => {
    recordConnectFailure(leaseId, connectFailureFromPageError(error));
    hooks?.onPageError?.(leaseId, error);
  });
  // A request the page turns into a download never reaches it as a response, so the lease's
  // session hears it from here or not at all (#2649).
  page.onDownload?.((download) => {
    if (download.url !== undefined) {
      hooks?.onDownload?.(leaseId, { url: download.url });
    }
  });
  await page.addInitScript?.(queueEarlyConsole, EARLY_CAPTURE_ARG);
}

/**
 * Report a closed lease — manual release, reaper and crash reclaim all funnel through the pool's
 * one release path. The wiring owns whether anything was kept FOR that lease and drops it.
 */
export function reportLeaseClosed(hooks: LeasePageErrorHooks | undefined, leaseId: string): void {
  hooks?.onLeaseClosed?.(leaseId);
}

/** How many console calls and error events a page keeps for an SDK that has not installed yet. */
export const EARLY_CAPTURE_LIMIT = 200;

/**
 * The argument for `queueEarlyConsole`. Every driven page gets the same one: a pool lease, and
 * `verify`'s own page. It looks for the SDK every `pollMs`, for at most `maxPolls` looks (30 s).
 */
export const EARLY_CAPTURE_ARG = {
  key: RETICLE_EARLY_CAPTURE,
  limit: EARLY_CAPTURE_LIMIT,
  pollMs: 50,
  maxPolls: 600,
};

interface EarlyCaptureArg {
  key: string;
  limit: number;
  pollMs: number;
  maxPolls: number;
}

type ConsoleFn = (...args: unknown[]) => void;

type EventCtor = new (type: string, init: Record<string, unknown>) => unknown;

interface W {
  console: Record<'error' | 'warn', ConsoleFn>;
  addEventListener(type: string, listener: (event: unknown) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: unknown) => void, capture: boolean): void;
  dispatchEvent(event: unknown): boolean;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
  Event: new (type: string) => { stopPropagation(): void };
  ErrorEvent: EventCtor;
  PromiseRejectionEvent: EventCtor;
  [key: string]: unknown;
}

/**
 * Init script: keep the console errors and warnings a page logs before the SDK installs.
 *
 * An app connects the SDK from a module script or a bundle, and both run after the page's own
 * classic scripts. An error such a script logs while the page loads was lost, so "no console
 * errors" passed on a page that logged one on every load. Playwright's own console event is not a
 * substitute: it also reports messages the browser writes itself (a failed WebSocket, which is how
 * the SDK's own first dial can fail), and the SDK's console channel has never counted those.
 *
 * So this keeps the RAW calls and events. Once the SDK has wrapped the console, this hands them to
 * it: each call goes through the console again and each event is dispatched again, so the SDK's own
 * handlers report them and the meaning of "console error" stays the SDK's. The SDK needs no code for
 * this, so a page that Reticle does not drive downloads nothing for it. Entries the bound did not
 * keep are declared with one console warning. Must stay self-contained: Playwright serialises the
 * function source into the page.
 */
export function queueEarlyConsole(arg: EarlyCaptureArg): void {
  const win = (globalThis as unknown as { window?: W }).window;
  if (win === undefined || win[arg.key] !== undefined) {
    return;
  }
  const capture = { queue: [] as unknown[], dropped: 0 };
  win[arg.key] = capture;
  const keep = (item: unknown): void => {
    if (win[arg.key] !== capture) {
      return;
    }
    if (capture.queue.length < arg.limit) {
      capture.queue.push(item);
    } else {
      capture.dropped += 1;
    }
  };
  const mine: Partial<Record<'error' | 'warn', ConsoleFn>> = {};
  for (const method of ['error', 'warn'] as const) {
    const original = win.console[method];
    const wrapper = (...args: unknown[]): void => {
      keep({ method, args });
      original.apply(win.console, args);
    };
    mine[method] = wrapper;
    win.console[method] = wrapper;
  }
  win.addEventListener('error', (event) => keep({ event }), true);
  win.addEventListener('unhandledrejection', (event) => keep({ event }), true);

  // A copy of a kept event: an event that has been dispatched once is copied, not sent again.
  const copy = (event: Record<string, unknown>): unknown => {
    if ('reason' in event) {
      return new win.PromiseRejectionEvent('unhandledrejection', {
        promise: event['promise'],
        reason: event['reason'],
      });
    }
    const init: Record<string, unknown> = {};
    for (const field of ['message', 'filename', 'lineno', 'colno', 'error']) {
      if (event[field] !== undefined) {
        init[field] = event[field];
      }
    }
    return new win.ErrorEvent('error', init);
  };
  // A `<script>`, `<img>` or `<link>` that failed to load dispatches a plain `Event` on its element,
  // and only the element names the URL. A copy on `window` loses it, and the SDK reported an error
  // with no message, no source and line 0 (#2220). So such an event is sent again from the same
  // element, and the SDK's capture listener on `window` reads the tag and the URL. A listener added
  // after the SDK's stops it on `window`, so the page's own handlers on the element do not run twice.
  // An element that left the page cannot reach `window`, so it gets the copy.
  const resend = (event: Record<string, unknown>): boolean => {
    const target = event['target'] as
      { isConnected?: unknown; dispatchEvent?: (event: unknown) => boolean } | null | undefined;
    if ('message' in event || 'reason' in event || true !== target?.isConnected) {
      return false;
    }
    const again = new win.Event('error');
    const stop = (seen: unknown): void => {
      if (seen === again) {
        again.stopPropagation();
      }
    };
    win.addEventListener('error', stop, true);
    try {
      target.dispatchEvent?.(again);
    } finally {
      win.removeEventListener('error', stop, true);
    }
    return true;
  };
  let polls = 0;
  const timer = win.setInterval(() => {
    polls += 1;
    // The SDK has installed when the console is no longer this script's own wrapper.
    const installed = win.console.error !== mine.error;
    if (!installed && polls < arg.maxPolls) {
      return;
    }
    win.clearInterval(timer);
    win[arg.key] = null;
    if (!installed) {
      return;
    }
    for (const item of capture.queue as Record<string, unknown>[]) {
      if ('method' in item) {
        win.console[item['method'] as 'error' | 'warn'](...(item['args'] as unknown[]));
      } else {
        const event = item['event'] as Record<string, unknown>;
        if (!resend(event)) {
          win.dispatchEvent(copy(event));
        }
      }
    }
    if (capture.dropped > 0) {
      win.console.warn(`reticle: ${String(capture.dropped)} early console entries were not kept`);
    }
  }, arg.pollMs);
}

// ── What a leased page opened outside itself ───────────────────────────────────────────────────

/**
 * What a leased page opened outside itself, kept per lease until the agent acts on it.
 *
 * A click that opened a native file picker, a new window or a download said nothing the agent
 * could see: headless Chromium drops a picker nobody listens to, a new window is a page the agent
 * never looked at, and a download lands in a temp folder that closes with the lease. The lease keeps
 * each one, numbered in the order it happened, and the act's answer says what opened (`left`).
 */

/** A picker the page opened, and when. */
export interface PendingFileChooser {
  readonly chooser: PooledFileChooser;
  readonly multiple: boolean;
  readonly openedAt: number;
  readonly seq: number;
}

/** A new window, numbered in the lease's order. */
export interface SeenPopup {
  readonly popup: PooledPopup;
  readonly seq: number;
}

/** A download, numbered in the lease's order. */
export interface SeenDownload {
  readonly download: PooledDownload;
  readonly seq: number;
}

/** The newest of each kind a lease opened, and the number of the last thing it opened. */
interface Opened {
  seq: number;
  /** The number of the last thing an answer reported. */
  reported: number;
  /** How many times the page went to another address. */
  navigations: number;
  chooser?: PendingFileChooser;
  popup?: SeenPopup;
  download?: SeenDownload;
}

const opened = new Map<string, Opened>();
/** Leases whose page reports what it opens. Only these wait after a click. */
const watched = new Set<string>();
/** Who waits for the next thing a lease opens. */
const waiting = new Map<string, Set<() => void>>();

/**
 * How long a click on a lease waits for something it opened and that has not arrived. The browser
 * reports a picker a moment after the click's own answer; seen on a lease, the first click said
 * nothing.
 * ponytail: a fixed wait on every click on a lease; if it shows in the benchmark's time per task,
 * have the page SDK report a file input click instead.
 */
export const FILE_CHOOSER_WAIT_MS = 150;

/**
 * How long a click on a link waits. On a real site the browser reports a download or a new window
 * only after a round trip to the server, which took longer than the wait above. The wait ends when
 * the page goes to another address, so an ordinary link answers as soon as it navigated.
 * ponytail: a link that neither navigates nor opens anything waits all of it; if the benchmark
 * shows it, have the page SDK say whether the link has a target or a download attribute.
 */
export const LINK_HANDOFF_WAIT_MS = 1500;

function openedOf(leaseId: string): Opened {
  const found = opened.get(leaseId) ?? { seq: 0, reported: 0, navigations: 0 };
  opened.set(leaseId, found);
  return found;
}

/** Record one thing the page opened, and wake whoever waits for it. */
function record(leaseId: string, add: (into: Opened, seq: number) => void): void {
  const into = openedOf(leaseId);
  into.seq += 1;
  add(into, into.seq);
  for (const wake of waiting.get(leaseId) ?? []) {
    wake();
  }
}

/** Listen on a leased page for what it opens outside itself. */
export function watchHandoffs(
  page: Pick<PooledPage, 'onFileChooser' | 'onPopup' | 'onDownload' | 'onNavigated'>,
  leaseId: string,
  now: () => number,
): void {
  if (
    undefined === page.onFileChooser &&
    undefined === page.onPopup &&
    undefined === page.onDownload
  ) {
    return;
  }
  watched.add(leaseId);
  page.onFileChooser?.((chooser) => {
    record(leaseId, (into, seq) => {
      into.chooser = { chooser, multiple: chooser.multiple, openedAt: now(), seq };
    });
  });
  page.onPopup?.((popup) => {
    record(leaseId, (into, seq) => {
      into.popup = { popup, seq };
    });
  });
  page.onDownload?.((download) => {
    record(leaseId, (into, seq) => {
      into.download = { download, seq };
    });
  });
  // The page went to another address: the click did what it was for, so nobody waits longer.
  page.onNavigated?.(() => {
    openedOf(leaseId).navigations += 1;
    for (const wake of waiting.get(leaseId) ?? []) {
      wake();
    }
  });
}

/** How many times the lease's page went to another address: the mark a link click takes. */
export function navigationSeq(leaseId: string): number {
  return opened.get(leaseId)?.navigations ?? 0;
}

/** The number of the last thing this lease opened: the mark an action takes before it runs. */
export function handoffSeq(leaseId: string): number {
  return opened.get(leaseId)?.seq ?? 0;
}

/** What opened after a mark: the newest of each kind. */
export interface OpenedAfter {
  fileChooser?: PendingFileChooser;
  popup?: SeenPopup;
  download?: SeenDownload;
}

function openedAfter(leaseId: string, mark: number, upTo = Number.POSITIVE_INFINITY): OpenedAfter {
  const now = opened.get(leaseId);
  const after = <T extends { seq: number }>(item: T | undefined): T | undefined =>
    item !== undefined && item.seq > mark && item.seq <= upTo ? item : undefined;
  const fileChooser = after(now?.chooser);
  const popup = after(now?.popup);
  const download = after(now?.download);
  return {
    ...(fileChooser === undefined ? {} : { fileChooser }),
    ...(popup === undefined ? {} : { popup }),
    ...(download === undefined ? {} : { download }),
  };
}

/**
 * What the lease opened after `mark`, waiting up to `ms` for the first thing when nothing came yet.
 * Empty for a lease whose page reports nothing. Returns at once when something is already there.
 */
export async function handoffsAfter(
  leaseId: string,
  mark: number,
  ms: number,
  navigationMark = Number.POSITIVE_INFINITY,
): Promise<OpenedAfter> {
  if (
    !watched.has(leaseId) ||
    handoffSeq(leaseId) > mark ||
    navigationSeq(leaseId) > navigationMark
  ) {
    return openedAfter(leaseId, mark);
  }
  const wakers = waiting.get(leaseId) ?? new Set<() => void>();
  waiting.set(leaseId, wakers);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      wakers.delete(done);
      resolve();
    }
    wakers.add(done);
  });
  return openedAfter(leaseId, mark);
}

/**
 * What opened after the last answer reported and up to `mark`: a popup of another site comes after
 * the click's answer (the browser reports it once its first page loaded), so the next answer says it.
 */
export function openedSinceReported(leaseId: string, mark: number): OpenedAfter {
  return openedAfter(leaseId, opened.get(leaseId)?.reported ?? 0, mark);
}

/** Everything up to the lease's last number has been said in an answer. */
export function markReported(leaseId: string): void {
  const now = opened.get(leaseId);
  if (now !== undefined) {
    now.reported = now.seq;
  }
}

/** The picker this lease has open, or undefined. */
export function pendingFileChooser(leaseId: string): PendingFileChooser | undefined {
  return opened.get(leaseId)?.chooser;
}

/** The picker was filled, or the lease closed: nothing is pending any more. */
export function forgetHandoffs(leaseId: string): void {
  const now = opened.get(leaseId);
  if (now !== undefined) {
    delete now.chooser;
    delete now.popup;
    delete now.download;
  }
}

/** The lease closed: it reports nothing more. */
function unwatch(leaseId: string): void {
  opened.delete(leaseId);
  watched.delete(leaseId);
  waiting.delete(leaseId);
  clearConnectFailure(leaseId);
}

/** Every listener a leased page gets before its first load: its errors, and what it opens. */
export async function listenOnLeasePage(
  page: PooledPage,
  leaseId: string,
  hooks: LeasePageErrorHooks | undefined,
  now: () => number,
): Promise<void> {
  watchHandoffs(page, leaseId, now);
  watchConnectConsole(page, leaseId);
  await listenForPageErrors(page, leaseId, hooks);
}

/** A lease closed: say so, and keep nothing it opened. */
export function closeLeaseListeners(hooks: LeasePageErrorHooks | undefined, leaseId: string): void {
  unwatch(leaseId);
  reportLeaseClosed(hooks, leaseId);
}
