/**
 * The pool's lease handle and lease record, its options, its limits, and its record of reaped
 * leases: the parts `BrowserPool` is built from.
 */

import type {
  InitScriptHandle,
  Launcher,
  PooledBrowser,
  PooledContext,
  AnsweredDialog,
  DownloadedUrl,
  PooledPage,
  PooledPageError,
  ScreenshotOptions,
} from './pool-contract.js';
import type { LeaseDialogs } from './lease-dialogs.js';
import type { SeedStorage } from '@reticlehq/core';
import type { LeaseEmulation } from './lease-emulation.js';

/** What one `BrowserPool#acquire` asks for. Every field is optional. */
export interface AcquireOptions {
  signal?: AbortSignal;
  /**
   * `'wait'` (the default) queues behind the cap. `'refuse'` is for a caller that has a person
   * or an agent waiting on the answer and no way to see a queue: it is told the pool is full.
   */
  whenFull?: 'wait' | 'refuse';
  sessionId?: string;
  /** Set by the pool when it starts a lease again on the origin a redirect landed on. */
  redirected?: boolean;
  seedStorage?: SeedStorage;
  owner?: string;
  /** In a browser with a window the person can watch. */
  headed?: boolean;
  /**
   * JavaScript installed before any page script runs, for this lease only. A view built for a
   * desktop shell calls bindings the shell injects (`window.go`, `window.runtime`, a preload
   * object) on mount; a stub here is what lets it reach its data path in a leased tab.
   */
  initScript?: string;
  /** Granted on the lease's origin before the first navigation, so the first render sees them. */
  permissions?: readonly string[];
  /** Accept a self-signed or local-CA dev certificate for this lease's context only (#1255). */
  ignoreHTTPSErrors?: boolean;
  /** Media and viewport set on the context, so the first paint already has them. */
  emulate?: LeaseEmulation;
  /** Start JS coverage before the page's first script, so load-time code is counted. */
  jsCoverage?: boolean;
  /** Per-lease lifetime in ms, capped at `maxLeaseTtlMs`. Defaults to the pool's `leaseTtlMs`. */
  ttlMs?: number;
}

/** A leased context+page for one flow. `release` frees the slot and closes the context. */
export interface Lease {
  readonly sessionId: string;
  readonly url: string;
  readonly navStatus?: number;
  release(): Promise<void>;
  /**
   * Hand the page the zero-install reader: evaluated in the live document, and added ahead of every
   * document this lease loads next. False when there is no reader, or the page cannot run one.
   * Rejects with `NotHtmlDocumentError` when the page is not an HTML document.
   */
  injectReader?(): Promise<boolean>;
  /** Whether the page's document has not reached `complete` yet. False when it cannot be read. */
  isLoading?(): Promise<boolean>;
}

/** Default lease time-to-live: a lease untouched for this long is presumed orphaned and reclaimed. */
export const DEFAULT_LEASE_TTL_MS = 5 * 60_000;
/** Upper bound on a per-lease lifetime requested at acquire or renew (#2316). */
export const MAX_LEASE_TTL_MS = 30 * 60_000;
/**
 * How long a lease outlives the MCP connection that took it. Long enough for an agent whose
 * connection only blipped to touch it again; short enough that a gone agent's window closes soon.
 */
export const ORPHANED_LEASE_GRACE_MS = 30_000;

/** Default cap on how long a lease's initial navigation may take before it fails (frees the slot). */
export const DEFAULT_NAV_TIMEOUT_MS = 30_000;

/**
 * How many reaped lease ids to remember. Only the most recent departure is ever asked about, so
 * this is slack for a burst sweep, not a history.
 */
const MAX_REMEMBERED_REAPED_LEASES = 64;

/**
 * The leases a pool reclaimed for going stale: how many, and the ids of the recent ones.
 *
 * The count answers "has anything ever aged out", which is not a question any caller actually has:
 * it latches true for the life of the daemon (#611). The ids answer the question the no-session
 * diagnosis is really asking — was THIS session a lease that aged out — so a closed human tab is no
 * longer blamed on an expired lease forever after.
 */
export class ReapedLeases {
  #count = 0;
  /** Most recent last. Bounded because a long-lived daemon reaps unboundedly many. */
  readonly #ids: string[] = [];

  /** How many leases were ever reclaimed. A lifetime total that never resets. */
  get count(): number {
    return this.#count;
  }

  /** Remember the leases one sweep reclaimed, and forget the oldest past the bound. */
  record(sessionIds: readonly string[]): void {
    this.#count += sessionIds.length;
    for (const sessionId of sessionIds) {
      this.#ids.push(sessionId);
      if (this.#ids.length > MAX_REMEMBERED_REAPED_LEASES) {
        this.#ids.shift();
      }
    }
  }

  /**
   * Whether `sessionId` is one of the last {@link MAX_REMEMBERED_REAPED_LEASES} reclaimed. An older
   * one answers `false`. That direction is the safe one: the diagnosis falls back to the generic
   * "the tab was closed" wording rather than inventing a lease.
   */
  has(sessionId: string): boolean {
    return this.#ids.includes(sessionId);
  }
}

export interface BrowserPoolOptions {
  /** Max simultaneous leased contexts. Over-cap acquires queue. */
  maxContexts: number;
  /** Stable id generator for lease sessionIds (injected to stay clock-/random-free in logic). */
  genSessionId: () => string;
  /** Injected clock (ms). Defaults to Date.now; tests pass a controllable one. */
  now?: () => number;
  /** A lease untouched for longer than this is reclaimed by sweepExpired. */
  leaseTtlMs?: number;
  /** Hard cap on per-lease lifetimes requested via acquire or renew. Defaults to MAX_LEASE_TTL_MS. */
  maxLeaseTtlMs?: number;
  /** Per-lease navigation timeout — a page that won't load fails its own lease, never blocks a slot. */
  navTimeoutMs?: number;
  /**
   * The zero-install reader, built where the daemon knows its own port and pairing token. A thunk so
   * the ~450KB build is only read if some page ever needs it; undefined when there is none to give.
   * Called with the lease url, because a page off loopback gets its own nonce, not the token.
   */
  zeroInstallScript?: (url: string) => string | undefined;
  /**
   * The WebSocket origin the reader dials (`ws://localhost:<port>`). A lease on a page that is not
   * on loopback adds it to the page's CSP `connect-src` (#2016). Absent: no page CSP is changed.
   */
  daemonOrigin?: string;
  /**
   * Sink for uncaught page errors — an import-time throw the SDK was never installed in time to
   * see (#1966). Called with the lease id, so the wiring can reach the session that connects for
   * this lease later. Optional: without it the pool hears errors and drops them, which is the
   * behaviour the repo had before the sink existed.
   */
  onPageError?: (leaseId: string, error: PooledPageError) => void;
  /**
   * Sink for lease release — manual release, the reaper, and a crash reclaim all funnel through
   * it. Lets the wiring drop state it kept FOR that lease (the page-error buffer) instead of
   * holding it for the life of the daemon. Optional: no sink, nothing to clean up.
   */
  onLeaseClosed?: (leaseId: string) => void;
  /**
   * Sink for each native dialog the pool answered, with the lease id. A dismissal is an answer of
   * "no" on the app's behalf, so the wiring records it for the verdict (#1350). `accepted` marks the
   * one `confirm` a press with the caller's `confirmDangerous` said yes to (#2167). Optional.
   */
  onDialog?: (leaseId: string, dialog: AnsweredDialog) => void;
  /**
   * Sink for each request a lease's page turned into a download, with the lease id. The page never
   * sees that response, so the wiring tells the session, and a pending navigation to that URL is not
   * reported as stuck (#2649). Optional: without it a download stays pending on session health.
   */
  onDownload?: (leaseId: string, download: DownloadedUrl) => void;
  /**
   * Launches a browser with a window, for a lease somebody wants to watch. Launched only when the
   * first headed lease is asked for. Absent: a headed lease is refused.
   */
  launchHeaded?: Launcher;
}

/** One browser the pool may hold, and the launch in flight for it. */
export interface BrowserSlot {
  readonly launch: Launcher | undefined;
  readonly headed: boolean;
  browser?: PooledBrowser | undefined;
  launching?: Promise<PooledBrowser> | undefined;
}

/** What a headed lease is refused with where no window can be opened. */
export const NO_HEADED_BROWSER = 'no headed browser can be opened here';

/**
 * An acquire that asked to be refused rather than queued found every slot taken (#1535). Queued,
 * it waited behind the cap with no deadline and no status, and `reticle drive` reported the 60 s
 * timeout as a daemon shutting down. The message names the cap and the one override for it.
 */
export class PoolAtCapacityError extends Error {
  constructor(readonly max: number) {
    super(
      `all ${String(max)} lease slots are in use. Release one (reticle_lease{action:"release"}, or ` +
        'stop a `reticle drive`), or raise RETICLE_MAX_CONTEXTS.',
    );
    this.name = 'PoolAtCapacityError';
  }
}

/**
 * What an acquire that asked for an init script is refused with when the page cannot run one.
 *
 * A refusal rather than a lease: the caller asked for a stub of the bindings a desktop shell
 * injects, and a tab opened without it would throw in the app's view and read as a broken app.
 */
export const INIT_SCRIPT_UNSUPPORTED =
  'Init script failed: this page does not support init scripts, so the requested stub would not be there';

export interface ActiveLease {
  /** Whether it lives in the headed browser: that browser's death is this lease's death. */
  headed: boolean;
  context: PooledContext;
  page: PooledPage;
  url: string;
  /** Who took it (one id per MCP attach). Only that caller is handed it again. */
  owner?: string;
  /** Last time an agent touched this lease (acquire or any tool call); drives orphan reclaim. */
  touchedAt: number;
  /** Effective lifetime for this lease in ms (capped at the pool's maxLeaseTtlMs). */
  ttlMs: number;
  /** When the connection that took it closed, until it is touched again. */
  detachedAt?: number;
  /**
   * The websocket address the page's SDK reported it could not reach, if it said so.
   *
   * One string, overwritten — not a buffer. The SDK retries and logs each failure, so accumulating
   * them would grow without bound for exactly the app that is already misconfigured, and every entry
   * after the first says the same thing.
   */
  dialFailureUrl?: string;
  /** How this page's native dialogs are answered, and the last one's message (#786, #2167). */
  dialogs: LeaseDialogs;
  /** Why the last screenshot of this lease failed, if it did. Cleared by the next one that works. */
  captureError?: string;
  /**
   * The disposable handle of the caller's init script, when the lease was opened with one — a stub
   * of the bindings a desktop shell injects. Disposed with the lease, so a reload or a later
   * navigation inside the lease keeps the stub.
   */
  hostStub?: InitScriptHandle;
  /** The production guard on this page's requests, re-asserted after mocks so it is asked first. */
  guard?: (method: string, url: string) => string | undefined;
  /**
   * The text of that init script, kept so a lease that asks for the SAME stub again is recognised and
   * reused instead of being torn down and remade — see `hostStubScript` and the lease tool's reuse.
   */
  hostStubScript?: string;
  /** What this lease was granted when it opened. It never changes on an open lease. */
  permissions: readonly string[];
  /** Whether its context accepts any TLS certificate (#1255). Fixed when the context is made. */
  ignoresHTTPSErrors: boolean;
  /** `widenedFor`: the origin added to this page's CSP `connect-src`, once one was (#2016). */
  csp: { widenedFor?: string };
}

/** Validate a requested per-lease TTL against the pool cap, falling back to `defaultTtl`. */
export function resolveLeaseTtl(
  requested: number | undefined,
  defaultTtl: number,
  maxTtl: number,
): number {
  if (requested === undefined) {
    return defaultTtl;
  }
  if (!Number.isFinite(requested) || requested <= 0 || requested > maxTtl) {
    throw new Error(`lease ttlMs must be between 1 and ${String(maxTtl)}`);
  }
  return requested;
}

/** Renew a live lease in place: reset its clock and optionally update its lifetime within `maxTtl`. */
export function renewActiveLease(
  lease: ActiveLease,
  now: number,
  maxTtl: number,
  ttlMs?: number,
): { ttlMs: number; expiresInMs: number } {
  if (ttlMs !== undefined) {
    lease.ttlMs = resolveLeaseTtl(ttlMs, lease.ttlMs, maxTtl);
  }
  lease.touchedAt = now;
  delete lease.detachedAt;
  return { ttlMs: lease.ttlMs, expiresInMs: lease.ttlMs };
}

/** Session ids whose lease has exceeded its own TTL or its post-detach grace window. */
export function expiredLeaseIds(active: ReadonlyMap<string, ActiveLease>, now: number): string[] {
  return [...active.entries()]
    .filter(
      ([, lease]) =>
        now - lease.touchedAt > lease.ttlMs ||
        (lease.detachedAt !== undefined && now - lease.detachedAt >= ORPHANED_LEASE_GRACE_MS),
    )
    .map(([sessionId]) => sessionId);
}

/** Remember recently reaped lease ids up to {@link MAX_REMEMBERED_REAPED_LEASES}. */
export function recordReapedLeases(history: string[], expired: readonly string[]): void {
  for (const sessionId of expired) {
    history.push(sessionId);
    if (history.length > MAX_REMEMBERED_REAPED_LEASES) {
      history.shift();
    }
  }
}

/** Remove every registered alias pointing at `sessionId`. */
export function dropAliasesFor(aliases: Map<string, string>, sessionId: string): void {
  for (const [registered, leaseId] of aliases) {
    if (leaseId === sessionId) {
      aliases.delete(registered);
    }
  }
}

/** Public session id (preferring alias) of an active lease on `origin` held by `owner`. */
export function findLeaseIdOnOrigin(
  active: ReadonlyMap<string, ActiveLease>,
  aliases: ReadonlyMap<string, string>,
  origin: string,
  owner: string | undefined,
): string | undefined {
  if (owner === undefined) {
    return undefined;
  }
  for (const [leaseId, lease] of active) {
    if (lease.owner !== owner || !URL.canParse(lease.url) || new URL(lease.url).origin !== origin) {
      continue;
    }
    for (const [alias, id] of aliases) {
      if (id === leaseId) {
        return alias;
      }
    }
    return leaseId;
  }
  return undefined;
}

/** Whether the page's document has not finished loading. A page that cannot be asked counts as loaded. */
export async function pageLoading(page: Pick<PooledPage, 'evaluate'>): Promise<boolean> {
  if (page.evaluate === undefined) {
    return false;
  }
  const state = await page.evaluate('document.readyState');
  return 'string' === typeof state && state !== 'complete';
}

/**
 * Capture a leased page, keeping any failure message on `lease.captureError` while leaving the
 * lease usable. Returns undefined when the lease is absent or its page has no screenshotter.
 */
export async function captureLeaseScreenshot(
  lease: ActiveLease | undefined,
  opts: ScreenshotOptions,
  onTouch: () => void,
): Promise<Uint8Array | undefined> {
  if (lease === undefined || lease.page.screenshot === undefined) {
    return undefined;
  }
  onTouch();
  delete lease.captureError;
  try {
    return await lease.page.screenshot(opts);
  } catch (error) {
    // A capture that fails is not a broken lease. Keep the reason and leave the lease usable,
    // so the screenshot error says why the browser capture failed.
    lease.captureError = error instanceof Error ? error.message : String(error);
    return undefined;
  }
}

/**
 * Drop every active lease belonging to a crashed browser slot, clear the slot, and return the
 * updated occupied count while waking queued waiters to relaunch.
 */
export function reclaimCrashedSlot(
  slot: BrowserSlot,
  crashed: PooledBrowser,
  active: Map<string, ActiveLease>,
  occupied: number,
  waiters: Array<() => void>,
): number {
  if (slot.browser !== crashed) {
    return occupied;
  } // a stale handler from a prior browser
  slot.browser = undefined;
  let freed = 0;
  for (const [id, lease] of active) {
    if (lease.headed !== slot.headed) {
      continue;
    }
    active.delete(id);
    freed += 1;
  }
  // A lease mid-acquire on the dead browser holds a slot too; it frees it in its own catch. When
  // every lease belonged to this browser, nothing else can be holding one.
  const nextOccupied = 0 === active.size ? 0 : Math.max(0, occupied - freed);
  for (const waiter of waiters.splice(0)) {
    waiter();
  } // let them re-claim + relaunch
  return nextOccupied;
}

/**
 * The HTTP status a navigation ended on, or undefined when the page shape reports none.
 *
 * Real Playwright answers `goto` with a response object exposing `status()`; the fakes hand back
 * whatever they like. A status accessor that THROWS says nothing usable, so it reads as absent
 * rather than breaking the lease that is otherwise fine.
 */
export function navStatusOf(navRes: unknown): number | undefined {
  if (null === navRes || 'object' !== typeof navRes || !('status' in navRes)) {
    return undefined;
  }
  const s: unknown = (navRes as { status?: unknown }).status;
  if ('function' === typeof s) {
    try {
      const code: unknown = s.call(navRes);
      return 'number' === typeof code ? code : undefined;
    } catch {
      return undefined;
    }
  }
  return 'number' === typeof s ? s : undefined;
}

/** A host without a leading `www.`: `www.example.com` and `example.com` are one site. */
function bareHost(host: string): string {
  return host.startsWith('www.') ? host.slice(4) : host;
}

/**
 * The URL the first load landed on, when it is the same site on another origin: the `www.` name
 * or the apex, or `https` for `http`. Undefined for a load that stayed, or that went to another site
 * (an identity provider keeps its own origin, and the lease never follows it). The landed URL keeps
 * the lease marker of the requested one.
 */
export function sameSiteLanding(requested: string, navRes: unknown): string | undefined {
  const read: unknown =
    null !== navRes && 'object' === typeof navRes && 'url' in navRes
      ? (navRes as { url?: unknown }).url
      : undefined;
  if ('function' !== typeof read) {
    return undefined;
  }
  try {
    const from = new URL(requested);
    const to = new URL(String(read.call(navRes)));
    if (from.origin === to.origin || bareHost(from.hostname) !== bareHost(to.hostname)) {
      return undefined;
    }
    for (const [key, value] of from.searchParams) {
      if (key.startsWith('__reticle') && !to.searchParams.has(key)) {
        to.searchParams.set(key, value);
      }
    }
    return to.toString();
  } catch {
    return undefined;
  }
}

/**
 * Thrown inside `acquire` to start the lease again on the URL `sameSiteLanding` gave. The marker,
 * the reader's nonce and the CSP widening are all for one origin, so the page on the landed origin
 * never connected.
 */
export class SameSiteRedirect extends Error {
  constructor(readonly url: string) {
    super(`the page landed on ${url}`);
  }
}

/** Throws `SameSiteRedirect` when the first load landed on the same site under another origin. */
export function throwOnSameSiteLanding(
  url: string,
  navRes: unknown,
  opts: Pick<AcquireOptions, 'redirected'>,
): void {
  const landed = true === opts.redirected ? undefined : sameSiteLanding(url, navRes);
  if (landed !== undefined) {
    throw new SameSiteRedirect(landed);
  }
}
