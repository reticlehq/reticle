/**
 * The real Playwright adapter behind BrowserPool: wraps `chromium.launch` into the pool's small
 * PooledBrowser/Context/Page interfaces. Kept thin and separate so the pool's lifecycle logic stays
 * unit-tested with a fake while this glue is exercised only by the e2e battery (it needs Chromium).
 *
 * Headless by default — the pool exists for fault-tolerant headless multi-agent testing.
 */

import type { Browser, Download, Page } from 'playwright';
import { startJsCoverage, takeJsCoverage } from '@/portal/input/js-coverage.js';
import { BrowserLaunchKind } from '@reticlehq/core/telemetry';
import {
  ActionType,
  HIDE_RETICLE_CHROME_CSS,
  RETICLE_OVERLAY_SELECTOR,
  ReticleEnv,
  redactUrl,
} from '@reticlehq/core';
import { launchChromium } from '@/launch-chromium.js';
import { pageViewportOptions } from '@/chromium-launch-options.js';
import { getSessionMetrics } from '@/telemetry/session-metrics.js';
import { classifyConnectFailure } from '@/telemetry/connect-failure.js';
import {
  chromiumInstallCommand,
  chromiumInstallDepsCommand,
  bundledPlaywrightVersion,
} from '@/command/cli/doctor/browser/chromium-hint.js';
import type { Launcher, PooledBrowser, PooledContext, PooledPage } from './browser-pool.js';
import type { FrameCaptureRisk, PooledScreencast, ScreenshotOptions } from './pool-contract.js';
import { installNetworkMocks } from '@/portal/input/network-mock.js';
import {
  performGesture,
  withChromePassThrough,
  type ElementBox,
} from '@/portal/input/real-input.js';
import { widenDocumentCsp } from './csp-widen.js';
import { contextEmulationOf } from './lease-emulation.js';
import { determinismConfigOf, installDeterminism } from './determinism.js';
import { watchPageRequests } from './page-requests.js';
import { grantLocalNetworkOnNavigation } from './context-permissions.js';
import { setMarkedInputFiles } from './pool-upload.js';

/** A key addresses focus, not a point; the gesture driver takes a box for every action. */
const NO_BOX: ElementBox = { x: 0, y: 0, width: 0, height: 0 };

/** The clock of a page whose caller gave none. */
const wallClock = (): number => Date.now();
const sleepFor = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// Every request, as a predicate: the mock installer clears the any-URL glob, and must not clear the
// production guard with it.
const ANY_URL = (): boolean => true;

/**
 * Reticle paints its own UI (presenter HUD, glow, annotator marks, tour) into the page. It is
 * time-varying, since the activity log and border state change with every command, so capturing it
 * makes a fresh screenshot of an unchanged page differ from its baseline. Playwright applies `style`
 * for the shot only and then reverts it, so the page under test is never changed. Disabling animations
 * settles any remaining transitions. Shared by every capture path, driven and leased, so both hide
 * the same set: core's `RETICLE_OVERLAY_SELECTOR`.
 */

export const SCREENSHOT_DETERMINISM = {
  style: HIDE_RETICLE_CHROME_CSS,
  animations: 'disabled',
} as const;

/**
 * How Playwright captures a leased tab: a PNG by default, a JPEG for a live picture. Every capture
 * hides Reticle's own UI with `SCREENSHOT_DETERMINISM`, the same as the driven path, so a lease
 * baseline shows the app and not the HUD.
 */

/** How long a popup's address is awaited: `window.open` starts at about:blank. */
const POPUP_URL_WAIT_MS = 2000;

const NON_COMMITTING_NAV_STATUSES = new Set([204, 205, 301, 302, 303, 307, 308]);
const CONTENT_DISPOSITION_HEADER = 'content-disposition';
const ATTACHMENT_DISPOSITION = 'attachment';

export interface DocumentNavRequest {
  isNavigationRequest(): boolean;
  frame(): unknown;
  url(): string;
}

export interface DocumentNavResponse {
  request(): DocumentNavRequest;
  status(): number;
  headers(): Record<string, string>;
}

export interface DocumentNavDownload {
  url(): string;
}

export interface DocumentNavPage {
  mainFrame(): unknown;
  on(event: 'response', listener: (response: DocumentNavResponse) => void): unknown;
  on(event: 'download', listener: (download: DocumentNavDownload) => void): unknown;
  on(event: 'framenavigated', listener: (frame: unknown) => void): unknown;
}

/**
 * Invoke `handler` only when the main frame commits a new document — not on same-document
 * navigations (`history.replaceState`, `pushState`, hash changes) that also emit `framenavigated`
 * (#1241). Ignores responses that never commit a document (HTTP 204/205, 301/302/303/307/308
 * redirects, downloads) and aborted navigations (no response). Guards `request.frame()`, which
 * Playwright documents may throw when a navigation request is issued before its frame exists.
 */
export function watchDocumentNavigations(page: DocumentNavPage, handler: () => void): void {
  const committing = new Set<DocumentNavRequest>();
  const isMainFrameNav = (request: DocumentNavRequest): boolean => {
    if (!request.isNavigationRequest()) {
      return false;
    }
    try {
      return request.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };
  page.on('response', (response) => {
    const request = response.request();
    if (!isMainFrameNav(request)) {
      return;
    }
    const disposition = (response.headers()[CONTENT_DISPOSITION_HEADER] ?? '').toLowerCase();
    if (
      NON_COMMITTING_NAV_STATUSES.has(response.status()) ||
      disposition.includes(ATTACHMENT_DISPOSITION)
    ) {
      return;
    }
    committing.add(request);
  });
  page.on('download', (download) => {
    const url = download.url();
    for (const request of committing) {
      if (request.url() === url) {
        committing.delete(request);
      }
    }
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && committing.size > 0) {
      committing.clear();
      handler();
    }
  });
}

/** How many redirected navigations a page remembers while waiting for a download. */
const MAX_REDIRECTED_NAVIGATIONS = 16;

export interface RedirectedRequest {
  isNavigationRequest(): boolean;
  url(): string;
  redirectedFrom(): RedirectedRequest | null;
}

export interface DownloadPage<D extends DocumentNavDownload> {
  on(event: 'request', listener: (request: RedirectedRequest) => void): unknown;
  on(event: 'framenavigated', listener: (frame: { url(): string }) => void): unknown;
  on(event: 'download', listener: (download: D) => void): unknown;
}

/**
 * Report each download with the URL the page first asked for.
 *
 * Playwright names a download by the last URL of a redirect chain. The page only knows the URL it
 * left for (`/export`, not the signed URL behind it), and session health matches on that one, so a
 * download behind a redirect stayed a pending navigation (#2649).
 *
 * A redirect is forgotten once it ends, as a download or as a page: a click on `<a download>` sends
 * no `request` event, so a later one at the same URL would get the first URL of the old redirect.
 */
export function watchDownloads<D extends DocumentNavDownload>(
  page: DownloadPage<D>,
  handler: (download: D, requestedUrl: string) => void,
): void {
  const requestedBy = new Map<string, string>();
  page.on('request', (request) => {
    if (!request.isNavigationRequest()) {
      return;
    }
    let first = request;
    for (let from = first.redirectedFrom(); null !== from; from = first.redirectedFrom()) {
      first = from;
    }
    requestedBy.delete(request.url()); // re-adding moves it to the newest end
    if (first === request) {
      return;
    }
    requestedBy.set(request.url(), first.url());
    if (requestedBy.size > MAX_REDIRECTED_NAVIGATIONS) {
      const oldest = requestedBy.keys().next().value;
      if (oldest !== undefined) {
        requestedBy.delete(oldest);
      }
    }
  });
  page.on('framenavigated', (frame) => {
    requestedBy.delete(frame.url().replace(/#.*$/, '')); // a request URL has no fragment
  });
  page.on('download', (download) => {
    const url = download.url();
    const requestedUrl = requestedBy.get(url) ?? url;
    requestedBy.delete(url);
    handler(download, requestedUrl);
  });
}

/**
 * Chromium can omit a cross-origin iframe outside the viewport in a full-page screenshot.
 * Inspect frame geometry without scrolling or changing the page. The result is conservative.
 */
type Viewport = { width: number; height: number };
type Position = { x: number; y: number };
type FrameBox = Position & Viewport;
type PageBounds = { viewport: Viewport; document: Viewport; scroll: Position };

const MIN_RECOVERABLE_FRAME_EDGE = 8;

function isViewport(value: unknown): value is Viewport {
  return (
    'object' === typeof value &&
    null !== value &&
    'width' in value &&
    'height' in value &&
    'number' === typeof value.width &&
    'number' === typeof value.height
  );
}

function isPageBounds(value: unknown): value is PageBounds {
  return (
    'object' === typeof value &&
    null !== value &&
    'viewport' in value &&
    'document' in value &&
    'scroll' in value &&
    isViewport(value.viewport) &&
    isViewport(value.document) &&
    'object' === typeof value.scroll &&
    null !== value.scroll &&
    'x' in value.scroll &&
    'y' in value.scroll &&
    'number' === typeof value.scroll.x &&
    'number' === typeof value.scroll.y
  );
}

function outsideViewport(box: FrameBox, viewport: Viewport): boolean {
  return (
    box.x < 0 ||
    box.y < 0 ||
    box.x + box.width > viewport.width ||
    box.y + box.height > viewport.height
  );
}

function visibleDocumentBox(box: FrameBox, document: Viewport): FrameBox | undefined {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const width = Math.min(document.width, box.x + box.width) - x;
  const height = Math.min(document.height, box.y + box.height) - y;
  if (width < MIN_RECOVERABLE_FRAME_EDGE || height < MIN_RECOVERABLE_FRAME_EDGE) {
    return undefined;
  }
  return { x, y, width, height };
}

async function originOf(frame: ReturnType<Page['mainFrame']>): Promise<string> {
  const origin: unknown = await frame.evaluate('globalThis.origin');
  if ('string' !== typeof origin) {
    throw new Error('Could not read the frame origin');
  }
  // Do not return credentials, paths, queries or fragments from page-controlled values.
  return 'null' === origin ? origin : new URL(origin).origin;
}

/**
 * Chromium can omit a cross-origin iframe outside the viewport in a full-page screenshot.
 * Inspect frame geometry without scrolling or changing the page. Frame indexes follow Playwright's
 * frame list.
 */
export async function frameCaptureRisks(page: Page): Promise<FrameCaptureRisk[]> {
  const main = page.mainFrame();
  const frames = page.frames();
  if (frames.length <= 1) {
    return [];
  }
  const bounds: unknown = await page.evaluate(`(() => {
    const viewport = { width: globalThis.innerWidth, height: globalThis.innerHeight };
    const root = document.documentElement;
    const body = document.body;
    return {
      viewport,
      scroll: { x: globalThis.scrollX, y: globalThis.scrollY },
      document: {
        width: Math.max(root?.scrollWidth ?? 0, body?.scrollWidth ?? 0, viewport.width),
        height: Math.max(root?.scrollHeight ?? 0, body?.scrollHeight ?? 0, viewport.height),
      },
    };
  })()`);
  if (!isPageBounds(bounds)) {
    throw new Error('Could not read the page bounds');
  }
  const mainOrigin = await originOf(main);
  const risks: FrameCaptureRisk[] = [];
  for (const [index, frame] of frames.entries()) {
    if (frame === main) {
      continue;
    }
    const element = await frame.frameElement();
    try {
      const box = await element.boundingBox();
      if (null === box) {
        continue;
      }
      const visible = visibleDocumentBox(
        { ...box, x: box.x + bounds.scroll.x, y: box.y + bounds.scroll.y },
        bounds.document,
      );
      if (
        visible === undefined ||
        !outsideViewport(
          { ...visible, x: visible.x - bounds.scroll.x, y: visible.y - bounds.scroll.y },
          bounds.viewport,
        )
      ) {
        continue;
      }
      const origin = await originOf(frame);
      // Two opaque origins both serialize as "null", but are not necessarily the same origin.
      if (origin !== mainOrigin || 'null' === origin) {
        risks.push({ index, origin });
      }
    } finally {
      await element.dispose();
    }
  }
  return risks;
}

export function screenshotOptions(opts: ScreenshotOptions): {
  fullPage: boolean;
  style?: string;
  animations?: 'disabled';
  type?: 'jpeg';
  quality?: number;
  scale?: 'css';
  clip?: { x: number; y: number; width: number; height: number };
} {
  // A step screenshot is evidence about the page, so it must not change it: `animations: disabled`
  // fast-forwards running animations to their end and fires their events in the app under test.
  if (true === opts.cssScale && opts.jpegQuality !== undefined) {
    return { fullPage: false, type: 'jpeg', quality: opts.jpegQuality, scale: 'css' };
  }
  const base = {
    ...SCREENSHOT_DETERMINISM,
    fullPage: true === opts.fullPage,
    ...(opts.clip === undefined ? {} : { clip: opts.clip }),
  };
  return opts.jpegQuality === undefined
    ? base
    : { ...base, type: 'jpeg', quality: opts.jpegQuality };
}

/** Where the hidden hosts' own visibility waits to be put back, on the page's window. */
const SHOT_HIDDEN_KEY = '__reticleShotHidden';
/** A string literal safe to splice into a script: JSON plus the characters that end one early. */
const scriptLiteral = (value: string): string =>
  JSON.stringify(value).replace(
    /[<>/\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const HIDE_CHROME_SCRIPT = `(() => { const held = []; for (const el of document.querySelectorAll(${scriptLiteral(RETICLE_OVERLAY_SELECTOR)})) { held.push([el, el.style.visibility]); el.style.visibility = 'hidden'; } window.${SHOT_HIDDEN_KEY} = held; })()`;
const RESTORE_CHROME_SCRIPT = `(() => { for (const [el, was] of window.${SHOT_HIDDEN_KEY} ?? []) el.style.visibility = was; delete window.${SHOT_HIDDEN_KEY}; })()`;

/**
 * A step screenshot with Reticle's own UI out of it. The step path injects nothing into the page
 * (no stylesheet, no fast-forwarded animation), so the HUD covered a third of every picture. Only
 * our own hosts change, by their own inline `visibility`, for this one capture, and are put back
 * whatever the capture did: the app's DOM, styles and events are not touched.
 */
export async function captureWithChromeHidden(
  page: { evaluate: (script: string) => Promise<unknown> },
  capture: () => Promise<Uint8Array>,
): Promise<Uint8Array> {
  await page.evaluate(HIDE_CHROME_SCRIPT);
  try {
    return await capture();
  } finally {
    await page.evaluate(RESTORE_CHROME_SCRIPT).catch(() => undefined);
  }
}

/**
 * How a leased tab navigates. Pure, and exported, because the decision in it is worth a test while
 * the rest of this file needs a real Chromium.
 *
 * `waitUntil: 'domcontentloaded'` — NOT Playwright's default of `load`. `load` waits for every
 * subresource, so an app with one that never finishes burns the whole nav budget and the lease then
 * reports "is the app running?" about an app that is running. Measured on the sveltekit fixture:
 * 30,501ms and a false diagnosis. The SDK connect is a module script and runs before
 * DOMContentLoaded, and the pool separately waits for the session to register, so the load event was
 * never what proved the page was usable.
 */
export function gotoOptions(timeoutMs: number | undefined): {
  waitUntil: 'domcontentloaded';
  timeout?: number;
} {
  return {
    waitUntil: 'domcontentloaded',
    // Absent, not zero: zero means "no timeout" to Playwright, which would turn a slow page into a
    // lease that never returns.
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  };
}

/**
 * Reload with the cache ignored, as Cmd+Shift+R does (#1785).
 *
 * Playwright's `page.reload()` is a plain reload: a module with a fresh cache entry is not fetched
 * again. The DevTools protocol's `Page.reload { ignoreCache: true }` is the browser's own hard
 * reload. The pool launches Chromium, so the protocol is always there.
 */
async function reloadIgnoringCache(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Page.reload', { ignoreCache: true });
  } finally {
    await cdp.detach();
  }
}

function wrapBrowser(browser: Browser, headless: boolean): PooledBrowser {
  return {
    isConnected: () => browser.isConnected(),
    newContext: async (opts): Promise<PooledContext> => {
      // Media, viewport and pointer ride on the context, so the first paint of the first page has
      // them. `pointer` becomes `hasTouch` here — see contextEmulationOf.
      const { ignoreHTTPSErrors, jsCoverage, ...emulate } = opts ?? {};
      const covering = new WeakSet<Page>();
      // A deterministic context needs a fixed viewport: a density is not set on a window's own size.
      const deterministic = emulate.deterministic;
      const context = await browser.newContext({
        ...(true === ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
        ...contextEmulationOf(emulate),
        ...pageViewportOptions(headless || deterministic !== undefined, emulate.viewport),
      });
      // On the context, so every page and frame of the lease gets it before its first script.
      if (deterministic !== undefined) {
        await context.addInitScript(installDeterminism, determinismConfigOf(deterministic));
      }
      return {
        newPage: async (opts): Promise<PooledPage> => {
          const page = await context.newPage();
          // A leased tab that follows a link to another public origin must still dial the bridge.
          grantLocalNetworkOnNavigation(page, context);
          // Before the first navigation, so the requests of the first load are counted. The pool
          // passes its own clock. A caller that wraps this context and drops it gets the wall clock,
          // as `BrowserPool` does when nobody injects one.
          const requests = watchPageRequests(page, opts?.now ?? wallClock);
          // Before the first navigation, so the code that runs while the page loads is counted.
          if (true === jsCoverage) {
            await startJsCoverage(page, covering);
          }
          return {
            goto: (url, opts) => page.goto(url, gotoOptions(opts?.timeoutMs)),
            close: () => page.close(),
            fetching: () => requests.fetching(),
            openRequest: () => requests.openRequest(),
            crashed: () => requests.crashed(),
            isClosed: () => page.isClosed(),
            evaluate: (script) => page.evaluate(script),
            // Playwright returns a Buffer; Uint8Array is what the visual store and differ take.
            // Same determinism as the driven path's capturePage: without it a lease baseline caught
            // the HUD, its activity log and the toolbar, and a HUD change read as a regression (#1355).
            frameCaptureRisks: () => frameCaptureRisks(page),
            screenshot: async (opts) => {
              const shoot = async (): Promise<Uint8Array> =>
                new Uint8Array(await page.screenshot(screenshotOptions(opts ?? {})));
              // A step capture injects no stylesheet, so our own hosts are hidden another way.
              return true === opts?.cssScale
                ? captureWithChromeHidden({ evaluate: (script) => page.evaluate(script) }, shoot)
                : shoot();
            },
            // Three moves, same as performGesture: a single move to the center can be a no-op if
            // the pointer was already there, and CSS :hover needs a native hit-test to apply.
            // Through Reticle's own UI, like every other real gesture (#992).
            hover: (x, y) =>
              withChromePassThrough(page, async () => {
                await page.mouse.move(x, y);
                await page.mouse.move(x + 1, y);
                await page.mouse.move(x, y);
              }),
            reloadIgnoringCache: () => reloadIgnoringCache(page),
            // The same wait rule as goto: `load` can wait forever on one slow subresource.
            goBack: (opts) => page.goBack(gotoOptions(opts?.timeoutMs)),
            goForward: (opts) => page.goForward(gotoOptions(opts?.timeoutMs)),
            url: () => page.url(),
            // The same driver `reticle drive` presses with, so a held key and a chord read alike.
            emulateMedia: (media) => page.emulateMedia(media),
            press: (args) => performGesture(page, ActionType.PRESS, NO_BOX, args, sleepFor),
            setInputFiles: (marker, files) => setMarkedInputFiles(page, marker, files),
            installMocks: (rules) => installNetworkMocks(page, [...rules]),
            // Registered after any mocks, so it is asked first; what it lets go falls back to them.
            guardRequests: async (decide) => {
              await page.route(ANY_URL, (route) => {
                const request = route.request();
                const refusal = decide(request.method(), request.url());
                return refusal === undefined
                  ? route.fallback()
                  : route.fulfill({
                      status: 403,
                      contentType: 'application/json',
                      body: JSON.stringify({ error: refusal }),
                    });
              });
            },
            setViewport: (size) => page.setViewportSize(size),
            jsCoverage: {
              start: () => startJsCoverage(page, covering),
              take: () =>
                covering.has(page) ? takeJsCoverage(page, covering) : Promise.resolve(undefined),
            },
            screencast: screencastOf(page),
            bringToFront: () => page.bringToFront(),
            onCrash: (handler) => page.on('crash', handler),
            onConsole: (handler) =>
              page.on('console', (msg) => {
                const locationUrl = msg.location().url;
                handler(msg.text(), '' === locationUrl ? undefined : locationUrl);
              }),
            // Playwright's `pageerror` carries the full exception even when the page's own window
            // listener never ran — the import-time throw that lands before any SDK is injected.
            onPageError: (handler) =>
              page.on('pageerror', (error) =>
                handler({
                  message: error.message,
                  ...(error.stack === undefined ? {} : { stack: error.stack }),
                }),
              ),
            onFileChooser: (handler) =>
              page.on('filechooser', (chooser) =>
                handler({
                  multiple: chooser.isMultiple(),
                  setFiles: (files) => chooser.setFiles([...files]),
                  setFilePaths: (paths) => chooser.setFiles([...paths]),
                }),
              ),
            onPopup: (handler) =>
              page.on('popup', (popup) =>
                handler({
                  url: async () => {
                    await popup
                      .waitForLoadState('domcontentloaded', { timeout: POPUP_URL_WAIT_MS })
                      .catch(() => undefined);
                    return popup.url();
                  },
                }),
              ),
            onDownload: (handler) =>
              watchDownloads<Download>(page, (download, requestedUrl) =>
                handler({
                  suggestedFilename: () => download.suggestedFilename(),
                  saveAs: (path) => download.saveAs(path),
                  // A click that becomes a download never reaches the page as a response; this
                  // event is the one witness that it ended as a file (#2649).
                  url: requestedUrl,
                }),
              ),
            onNavigated: (handler) =>
              page.on('framenavigated', (frame) => {
                if (frame === page.mainFrame()) {
                  handler();
                }
              }),
            onDocumentNavigated: (handler) => {
              watchDocumentNavigations(page, handler);
            },
            onDialog: (handler) =>
              page.on('dialog', (dialog) =>
                handler({
                  message: dialog.message(),
                  kind: dialog.type(),
                  dismiss: () => dialog.dismiss(),
                  accept: () => dialog.accept(),
                }),
              ),
            addInitScript: async (script, arg) => {
              const handle = (await page.addInitScript(script as never, arg)) as
                { dispose?: () => Promise<void> } | undefined;
              const dispose = handle?.dispose;
              if ('function' !== typeof dispose) {
                throw new Error(
                  'Storage seeding failed: Playwright page.addInitScript did not return a disposable handle',
                );
              }
              return { dispose: () => dispose() };
            },
          };
        },
        addCookies: (cookies) => context.addCookies(cookies),
        grantPermissions: (permissions, opts) => context.grantPermissions(permissions, opts),
        clearPermissions: () => context.clearPermissions(),
        // On the context, so a page route that falls back still reaches it. See csp-widen.ts.
        widenCsp: async (origin, onWidened) => {
          await context.route(ANY_URL, (route) => widenDocumentCsp(route, origin, onWidened));
        },
        close: () => context.close(),
      };
    },
    close: () => browser.close(),
    onDisconnected: (handler) => browser.on('disconnected', handler),
  };
}

/**
 * The fix for the most common first-run failure: Chromium isn't installed for Playwright.
 *
 * Pinned to the playwright this process bundles. Unpinned, `npx` fetches the latest playwright and
 * installs ITS browser revision — a build this launcher will never look at — so the user follows the
 * advice, it succeeds, and the next launch fails identically. Shares one builder with `doctor` so
 * the two cannot suggest different commands for the same missing browser.
 *
 * When Playwright's error names the executable the failed launch looked for, the message names
 * it too, the way the preflight refusal and the doctor line already do. Without it the launch
 * translation was the one surface that hid the evidence: a daemon whose HOME
 * or PLAYWRIGHT_BROWSERS_PATH differs from the shell that ran the install keeps refusing after a
 * successful install, and a bare command gives the reader no way to see that the lookup is aimed at
 * a root nothing was installed into (#691).
 */
function chromiumMissingHint(executablePath?: string): string {
  const command = chromiumInstallCommand(bundledPlaywrightVersion());
  return executablePath === undefined
    ? `Chromium is not installed for Playwright. Run: ${command}`
    : `Chromium is not installed for Playwright — looked for ${executablePath}. Run: ${command}`;
}

/**
 * The executable Playwright's error says the failed launch looked for, or undefined when the
 * error names none.
 *
 * Playwright reports the build the failed launch actually used — `Executable doesn't exist at
 * <path>` — whether that is the bundled build, the RETICLE_CHROMIUM_PATH executable, or an
 * installed Chrome or Edge. Reading it here keeps the hint honest: a fresh bundled-path lookup
 * would name a build nobody tried whenever the launch used anything else.
 */
function pathFromPlaywrightError(msg: string): string | undefined {
  // Playwright puts the path at the end of the line, and a Windows path can hold a space
  // (for example C:\Users\Jo Doe). Read to the end of the line and trim the result.
  const found = /executable doesn.?t exist at (.+)$/im.exec(msg);
  if (null === found) {
    return undefined;
  }
  const captured = found[1];
  if (undefined === captured) {
    return undefined;
  }
  const path = captured.trim();
  return '' === path ? undefined : path;
}

/**
 * A DIFFERENT first-run failure from the one above: the browser binary is already there, but the
 * host is missing the OS-level shared libraries (e.g. `libnspr4.so`) Playwright's own
 * host-requirement check refuses to launch without. `npx playwright install chromium` does nothing
 * for this — it re-downloads a binary that was never the problem — so this needs its own hint
 * pointing at `install-deps`, pinned the same way and for the same reason as the one above.
 */
const CHROMIUM_MISSING_DEPS_HINT = `Chromium is installed, but the host system is missing shared-library dependencies it needs. Run: ${chromiumInstallDepsCommand(bundledPlaywrightVersion())}`;

const ALLOWED_CDP_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

/** A failure to validate or connect to the browser named by `RETICLE_CDP_URL`. */
export class CdpConnectError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CdpConnectError';
  }
}

function validateCdpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new CdpConnectError(
      `${ReticleEnv.CDP_URL} (${redactUrl(raw)}) is not a valid CDP endpoint URL (expected http://, https://, ws://, or wss://). Fix or unset ${ReticleEnv.CDP_URL}.`,
    );
  }
  if (!ALLOWED_CDP_PROTOCOLS.has(parsed.protocol)) {
    throw new CdpConnectError(
      `${ReticleEnv.CDP_URL} (${redactUrl(raw)}) uses unsupported protocol ${parsed.protocol} (expected http://, https://, ws://, or wss://). Fix or unset ${ReticleEnv.CDP_URL}.`,
    );
  }
  return raw;
}

function cdpConnectFailure(cdpUrl: string, err: unknown): CdpConnectError {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const firstLine = (rawMsg.split('\n')[0] ?? rawMsg).trim();
  return new CdpConnectError(
    `could not connect to browser at ${ReticleEnv.CDP_URL} (${redactUrl(cdpUrl)}): ${firstLine}. Make sure the browser is running with --remote-debugging-port, or unset ${ReticleEnv.CDP_URL}.`,
    { cause: err },
  );
}

/**
 * A Launcher that connects to an existing browser over CDP when `cdpUrl` is set, or boots a real
 * Chromium and adapts it to the pool's interface.
 */
export function playwrightLauncher(opts: { headless?: boolean; cdpUrl?: string } = {}): Launcher {
  const headless = opts.headless ?? true;
  const trimmedCdpUrl = opts.cdpUrl?.trim();
  const cdpUrl =
    trimmedCdpUrl !== undefined && trimmedCdpUrl.length > 0 ? trimmedCdpUrl : undefined;
  // `playwright` is an OPTIONAL dependency. A static value-import here would be pulled in by the
  // server's main entry (index.ts re-exports this module) and crash the whole process with
  // ERR_MODULE_NOT_FOUND on any install without Chromium — the CLI, the MCP server, everything.
  // Import it lazily, only when a browser is actually launched, so absence fails at drive-time
  // (where it's meaningful) instead of at import-time (where it kills unrelated features).
  if (cdpUrl !== undefined) {
    return async () => {
      const validUrl = validateCdpUrl(cdpUrl);
      const { chromium } = await import('playwright');
      const settle = getSessionMetrics().recordConnectAttempt(BrowserLaunchKind.ATTACHED);
      try {
        // An attached browser owns its own window size, so keep viewport null unless requested.
        const browser = wrapBrowser(await chromium.connectOverCDP(validUrl), false);
        settle();
        return browser;
      } catch (err) {
        settle(classifyConnectFailure(err));
        throw cdpConnectFailure(validUrl, err);
      }
    };
  }
  return async () => {
    const { chromium } = await import('playwright');
    // A pooled launch serves N parallel leases, so this counts BROWSERS, not contexts — which is the
    // number that actually costs memory and the one that explains a slow machine.
    const settle = getSessionMetrics().recordConnectAttempt(BrowserLaunchKind.POOLED);
    try {
      const browser = wrapBrowser(await launchChromium(chromium, headless), headless);
      settle();
      return browser;
    } catch (err) {
      settle(classifyConnectFailure(err));
      const msg = err instanceof Error ? err.message : String(err);
      const hint = chromiumLaunchHint(msg);
      throw hint !== undefined ? new Error(hint) : err;
    }
  };
}

/**
 * Turn Playwright's raw launch error into the one command that fixes it, or undefined when it is
 * not a missing-browser failure. Shared by the pooled and the drive launch, so `reticle verify` on
 * a fresh machine gets the same advice as a lease.
 */
export function chromiumLaunchHint(msg: string): string | undefined {
  // Checked FIRST: Playwright's host-requirement validation error also contains
  // "browserType.launch", so the generic check below would otherwise misdiagnose it as a
  // missing binary and send the user through a fix that changes nothing.
  // Two wordings of the same failure: Playwright's host check, and the loader's own refusal when the
  // browser starts without a library (`libnspr4.so: cannot open shared object file`). The second
  // also names `browserType.launch`, so it read as a missing browser.
  if (/host system is missing dependencies|cannot open shared object file/i.test(msg)) {
    return CHROMIUM_MISSING_DEPS_HINT;
  }
  if (/executable doesn.?t exist|playwright install|browsertype\.launch/i.test(msg)) {
    return chromiumMissingHint(pathFromPlaywrightError(msg));
  }
  return undefined;
}

const MAX_CONTEXTS_CEILING = 8;
const MAX_CONTEXTS_FLOOR = 1;
/**
 * Hard backstop for an EXPLICIT RETICLE_MAX_CONTEXTS. The operator override still wins for any
 * realistic value (well above the CPU-derived ceiling), but a typo/abuse like 5000 can't spawn 5000
 * browser contexts and exhaust memory/FDs — the fork-bomb the function's own comment warns about.
 */
const MAX_CONTEXTS_HARD_CEILING = 128;

/**
 * Resolve the pool's concurrency cap. An explicit RETICLE_MAX_CONTEXTS wins (clamped to
 * [1, hard ceiling]); otherwise scale with the machine but never above the CPU-derived ceiling.
 * Pure (env value + cpu count passed in) so it's testable.
 */
export function resolveMaxContexts(envValue: string | undefined, cpuCount: number): number {
  if (envValue !== undefined) {
    const parsed = parseInt(envValue, 10);
    if (!isNaN(parsed) && parsed >= MAX_CONTEXTS_FLOOR) {
      return Math.min(MAX_CONTEXTS_HARD_CEILING, parsed);
    }
  }
  const byCpu = Math.max(MAX_CONTEXTS_FLOOR, cpuCount - 1);
  return Math.min(MAX_CONTEXTS_CEILING, byCpu);
}

/** How the screencast encodes a frame. JPEG at this quality keeps text readable at a fraction of PNG. */
const SCREENCAST = { format: 'jpeg', quality: 70, maxWidth: 1600, maxHeight: 1600 } as const;

/**
 * The page's screencast through its own CDP session. Navigations come from that session too, not
 * from Playwright's `framenavigated`: events on one CDP session arrive in order, so the recorder
 * hears of a new document before any frame of it. Across two sessions that order is not promised.
 */
function screencastOf(page: Page): PooledScreencast {
  let cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>> | undefined;
  return {
    start: async (on) => {
      try {
        const session = await page.context().newCDPSession(page);
        cdp = session;
        session.on('Page.frameNavigated', (event) => {
          if (event.frame.parentId === undefined) {
            on.navigated();
          }
        });
        session.on('Page.screencastFrame', (event) => {
          on.frame(Buffer.from(event.data, 'base64'), (event.metadata.timestamp ?? 0) * 1000);
          session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {
            // The page closed between the frame and its ack: nothing more will come.
          });
        });
        await session.send('Page.enable');
        await session.send('Page.startScreencast', SCREENCAST);
        return true;
      } catch {
        return false; // not Chromium, or the page closed: the lease cannot record
      }
    },
    stop: async () => {
      const session = cdp;
      cdp = undefined;
      try {
        await session?.send('Page.stopScreencast');
        await session?.detach();
      } catch {
        // The page closed first: the cast ended with it.
      }
    },
  };
}
