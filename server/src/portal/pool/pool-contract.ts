/**
 * What the pool drives, stated as interfaces and nothing else.
 *
 * A leaf: `storage-seed.ts` needs four of these shapes and had to import them back out of
 * `browser-pool.ts`, which imports IT. Real Playwright `Page`/`BrowserContext`/`Browser` satisfy
 * these structurally, which is how the pool stays testable without a real Chromium.
 */

import type { RealInputArgs, RealInputResult } from '@/portal/input/real-input.js';
import type { LeaseEmulation, LeaseMedia } from './lease-emulation.js';
import type { ScriptCoverage } from '@/portal/input/js-coverage.js';

/** JS coverage on one page: start it, and take what ran since the previous take. */
export interface PooledCoverage {
  /** False when the page cannot measure coverage. */
  start(): Promise<boolean>;
  /** Undefined when coverage was not running; the first take does not start it. */
  take(): Promise<ScriptCoverage[] | undefined>;
}

/** Named bytes handed to a browser file input or native file picker. */
export interface PooledFileBuffer {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Files handed to `setInputFiles`: either disk paths or named buffers (#1556). */
export type PooledUploadPayload = readonly string[] | readonly PooledFileBuffer[];

/** A native file picker the page opened, held until it is filled. */
export interface PooledFileChooser {
  readonly multiple: boolean;
  setFiles(files: readonly PooledFileBuffer[]): Promise<void>;
  /** Fill the picker from disk paths without reading the bytes into Node (#1556). */
  setFilePaths?(paths: readonly string[]): Promise<void>;
}

/** A new window or tab the page opened. `url` waits a moment for its first address. */
export interface PooledPopup {
  url(): Promise<string>;
}

/** A file the page downloaded. `saveAs` resolves when the file is complete. */
export interface PooledDownload {
  suggestedFilename(): string;
  saveAs(path: string): Promise<void>;
  /** The URL the page asked for, before any redirect. Absent: session health cannot match it to a navigation. */
  readonly url?: string;
}

/** The minimal page surface the pool drives. Real Playwright `Page` satisfies this. */
export interface PooledPage {
  goto(url: string, opts?: { timeoutMs?: number }): Promise<unknown>;
  close(): Promise<void>;
  /** Fires when THIS page's renderer crashes — lets the pool reclaim just this lease, not the fleet. */
  onCrash(handler: () => void): void;
  /**
   * Fires for each console message the page logs. OPTIONAL: a fake that does not implement it makes
   * the pool record nothing, which is the correct degradation — an absent dial address must read as
   * "the page said nothing", never as "the page dialled correctly".
   */
  onConsole?(handler: (text: string, locationUrl?: string) => void): void;
  /**
   * Fires for each error the page threw with no handler for it — an import-time module throw
   * included. OPTIONAL like `onConsole`: a fake without it makes the pool hear nothing, which
   * degrades to the old behaviour instead of inventing an error nobody reported. The handler must
   * be installed BEFORE the first navigation — an import-time throw lands during `goto`, and a
   * listener attached after it reads a broken page as healthy (#1966).
   */
  onPageError?(handler: (error: PooledPageError) => void): void;
  /**
   * Fires when the page opens a native file picker. OPTIONAL: a page without it reports no picker,
   * and an action that opened one says nothing about it, as before.
   */
  onFileChooser?(handler: (chooser: PooledFileChooser) => void): void;
  /** Fires when the page opens a new window or tab. OPTIONAL, like `onFileChooser`. */
  onPopup?(handler: (popup: PooledPopup) => void): void;
  /** Fires when the page starts a download. OPTIONAL, like `onFileChooser`. */
  onDownload?(handler: (download: PooledDownload) => void): void;
  /** Fires when the page itself goes to another address. OPTIONAL, like `onFileChooser`. */
  onNavigated?(handler: () => void): void;
  /**
   * Fires when the main frame commits a new document (not a same-document history or hash
   * change). OPTIONAL, like `onNavigated`.
   */
  onDocumentNavigated?(handler: () => void): void;
  /**
   * Capture the page as a PNG, or a JPEG at `jpegQuality` (a live picture, where size matters more). OPTIONAL, like `onConsole`: a fake that does not implement it makes
   * the pool report "no provider", which is the correct degradation — an absent screenshotter must
   * read as "this context cannot be captured", never as a blank image that a visual diff would then
   * compare against and pass.
   */
  screenshot?(opts?: ScreenshotOptions): Promise<Uint8Array>;
  /** Inspect offscreen cross-origin frames before accepting a full-page screenshot. */
  frameCaptureRisks?(): Promise<FrameCaptureRisk[]>;
  /**
   * Move the real pointer to (x, y) so CSS `:hover` applies. OPTIONAL, like `screenshot`: a fake
   * that does not implement it makes hover refuse rather than dispatch a synthetic mouseover that
   * reports dispatched/settled while the styles never ran.
   */
  hover?(x: number, y: number): Promise<void>;
  /**
   * Press a key with the real keyboard; it goes to whatever holds focus. OPTIONAL, like `hover`: a
   * page without it keeps the in-page dispatcher, whose synthetic Tab moves no focus.
   */
  press?(args: RealInputArgs): Promise<RealInputResult>;
  /**
   * Set files on the `<input type="file">` marked with `UPLOAD_LEASE_TARGET_ATTR`, then clear that
   * marker. OPTIONAL, like `press`: a page without it keeps the bridge upload route (#1556).
   */
  setInputFiles?(marker: string, files: PooledUploadPayload): Promise<void>;
  /**
   * Reload the page with the browser cache ignored for the document and every subresource, as
   * Cmd+Shift+R does. OPTIONAL: without it a hard reload can only re-fetch the document (#1785).
   */
  reloadIgnoringCache?(): Promise<void>;
  /**
   * Move one entry back or forward in the page's history, as the browser buttons do (#1844).
   * OPTIONAL, like `reloadIgnoringCache`: without them a lease with no SDK cannot move this way.
   */
  goBack?(opts?: { timeoutMs?: number }): Promise<unknown>;
  goForward?(opts?: { timeoutMs?: number }): Promise<unknown>;
  /** The URL the page is on now, as the browser knows it. OPTIONAL: without it nobody can say. */
  url?(): string;
  /** Set prefers-color-scheme and prefers-reduced-motion. OPTIONAL: without it the media stay. */
  emulateMedia?(media: LeaseMedia): Promise<void>;
  /**
   * Whether the page has a request in flight, or one ended a moment ago (see `trackPageRequests`).
   * OPTIONAL: without it only the document's `readyState` says whether the page is loading.
   */
  fetching?(): boolean;
  /** The method and path of the oldest open request (see `trackPageRequests`). OPTIONAL. */
  openRequest?(): string | undefined;
  /** Whether the page is closed. OPTIONAL: without it a failed question to the page rejects. */
  isClosed?(): boolean;
  /** Whether the page's renderer crashed. OPTIONAL. */
  crashed?(): boolean;
  /** Evaluate a script in the page's current document. OPTIONAL: without it no reader is injected. */
  evaluate?(script: string): Promise<unknown>;
  /** Add an init script to run after document creation but before any page scripts run. */
  addInitScript?<Arg>(
    script: ((arg: Arg) => void) | string,
    arg?: Arg,
  ): Promise<InitScriptHandle | void>;
  /**
   * Install (or clear) network mocks on this page. OPTIONAL: a fake that does not implement it
   * makes `reticle_network_mock` refuse rather than claiming it stubbed a request it cannot intercept.
   */
  installMocks?(rules: readonly PooledMockRule[]): Promise<void>;
  /**
   * Answer every request this page sends through `decide`: a string refuses it (403, the string as
   * the error), undefined lets it go. OPTIONAL, like `installMocks`. A production drive uses it so a
   * refused request never reaches the live service.
   */
  guardRequests?(decide: (method: string, url: string) => string | undefined): Promise<void>;
  /**
   * Resize this page's viewport. OPTIONAL, like `installMocks`: a fake that does not implement it
   * makes `reticle_viewport` refuse rather than claim a resize the page never took.
   *
   * A lease IS a real browser page, so the resize was always possible — the tool simply had no route
   * to it and consulted only the driven-provider path. On an SDK-only install there is no such
   * provider, so mobile-only UI (a `lg:hidden` hamburger, a drawer that only mounts under a
   * breakpoint) could not be driven at all without installing Playwright separately.
   */
  setViewport?(size: { width: number; height: number }): Promise<void>;
  /**
   * Fires when the page opens a native `window.confirm`/`alert`/`prompt`. OPTIONAL, like `onConsole`:
   * a fake that does not implement it means the pool cannot see or arbitrate the dialog, and the
   * page is left to whatever the underlying engine does with no listener attached.
   *
   * The pool always dismisses on this handler (see `acquire`) — a page blocked on a native dialog
   * previously wedged the whole session (every subsequent tool call timed out and no recovery
   * existed short of restarting the daemon), because nothing in the stack ever answered it.
   */
  onDialog?(handler: (dialog: PooledDialog) => void): void;
  /**
   * Make this the visible tab. OPTIONAL, like `onDialog`: a page opened beside others can start
   * hidden, and a hidden tab throttles timers and rAF so nothing on it verifies (#1351).
   */
  bringToFront?(): Promise<void>;
  /**
   * JS coverage of this page. OPTIONAL, like `installMocks`: a page without it makes the
   * coverage tool refuse rather than report that no code ran.
   */
  jsCoverage?: PooledCoverage;
  /** Frames of what the page shows. OPTIONAL: Chromium only; without it a lease cannot record. */
  screencast?: PooledScreencast;
}

/**
 * A page's screencast: each frame as a JPEG with its time (epoch ms), and each main-frame
 * navigation, told on the same channel as the frames so a frame of a new document never arrives
 * before the navigation that made it.
 */
export interface PooledScreencast {
  /** False when the page cannot cast. */
  start(on: { frame(jpeg: Uint8Array, at: number): void; navigated(): void }): Promise<boolean>;
  stop(): Promise<void>;
}

/** A native dialog the page opened, handed to the pool so it can be dismissed instead of left blocking. */
export interface PooledDialog {
  /** The dialog's message text — kept for diagnostics (`BrowserPool#lastDialogMessage`). */
  readonly message: string;
  /** `alert`, `confirm`, `prompt` or `beforeunload`, as the engine names it. Absent: dismissed. */
  readonly kind?: string;
  dismiss(): Promise<void>;
  /** Answer yes. OPTIONAL: only a `confirm` that the press said yes to is accepted (#2167). */
  accept?(): Promise<void>;
}

/**
 * A request the browser turned into a file download, by the URL it was requested at. Session health
 * reads it: a pending navigation to that URL ended as a file, so it is not stuck (#2649).
 */
export interface DownloadedUrl {
  readonly url: string;
}

/** A native dialog the pool answered: `accepted` when it said yes to a `confirm` (#2167). */
export type AnsweredDialog = Pick<PooledDialog, 'kind' | 'message'> & {
  readonly accepted?: boolean;
};

/**
 * One uncaught error the page threw, as the engine reported it. The message is the exception text
 * without the console's `Uncaught ` prefix; the stack is present when the engine had one.
 */
export interface PooledPageError {
  readonly message: string;
  readonly stack?: string;
}

export interface InitScriptHandle {
  dispose(): Promise<void>;
}

export interface PooledCookie {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

/**
 * One interception rule the pool can install. Same fields as the drive-path mock rule, kept here so
 * the pool does not import Playwright.
 */
export interface PooledMockRule {
  urlContains: string;
  method?: string;
  status?: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  delayMs?: number;
  abort?: boolean;
  /** Send the request on to this origin; the path and query stay (see network-mock.ts). */
  forwardTo?: string;
}

/** An isolated browsing context (cookies/storage). Real Playwright `BrowserContext` satisfies this. */
export interface PooledContext {
  /**
   * `now` is the pool's clock, for the page's request tracker. Optional, so that a wrapper that
   * calls `newPage()` keeps working: the page then uses the wall clock.
   */
  newPage(opts?: { now: () => number }): Promise<PooledPage>;
  close(): Promise<void>;
  addCookies?(cookies: PooledCookie[]): Promise<void>;
  /**
   * Grant browser permissions on this context. OPTIONAL, like `addCookies`: a context that cannot
   * grant makes a lease that asked for permissions refuse, rather than open with none granted while
   * the caller believes otherwise.
   */
  grantPermissions?(permissions: string[], opts?: { origin?: string }): Promise<void>;
  /** Drop every permission granted on this context. OPTIONAL, for the same reason. */
  clearPermissions?(): Promise<void>;
  /**
   * Add `origin` to the `connect-src` of each top document's CSP, and call `onWidened` when that
   * changed a response (see `csp-widen.ts`). OPTIONAL: without it a deployed page with a strict CSP
   * blocks the reader, and the lease says `sdk_never_dialled`, which is true.
   */
  widenCsp?(origin: string, onWidened: () => void): Promise<void>;
}

/** The launched browser. Real Playwright `Browser` satisfies this. */
export interface PooledBrowser {
  isConnected(): boolean;
  /**
   * `ignoreHTTPSErrors` accepts a self-signed or local-CA certificate for this context only.
   * `jsCoverage` starts JS coverage on each page before its first script runs.
   */
  newContext(
    opts?: { ignoreHTTPSErrors?: boolean; jsCoverage?: boolean } & LeaseEmulation,
  ): Promise<PooledContext>;
  close(): Promise<void>;
  /** Fires when the browser process dies/crashes so the pool can relaunch on the next acquire. */
  onDisconnected(handler: () => void): void;
}

/** Produces a freshly launched browser. Injected so tests can supply a fake. */
export type Launcher = () => Promise<PooledBrowser>;

/** A frame that a full-page browser screenshot may omit. Origins exclude URL credentials and paths. */
export interface FrameCaptureRisk {
  index: number;
  origin: string;
}

/** How a page is captured: the whole page or the viewport, and JPEG at a quality instead of PNG. */
export interface ScreenshotOptions {
  fullPage?: boolean;
  jpegQuality?: number;
  /** One image pixel per CSS pixel, so a high-density display does not double a step screenshot. */
  cssScale?: boolean;
  /** One region of the page, in CSS pixels: what `reticle_screenshot { clip | ref }` asked for. */
  clip?: { x: number; y: number; width: number; height: number };
}
