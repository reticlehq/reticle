import { realmOf, AppRuntime, isOpaqueOrigin, ReticleTool } from '@reticlehq/core';

/**
 * Turn a bare command timeout into something the reader can act on.
 *
 * The default message — `command 'snapshot' timed out after 8000ms` — is eight seconds of silence
 * followed by a fact with no cause. For a Tauri app the cause is usually not a bug in the app: its
 * window was hidden before the webview had ever been PRESENTED, and a webview that has never been
 * presented never loads its page. The session stays connected, so nothing looks wrong, and the
 * developer goes hunting through their own code for a fault that is not there.
 *
 * Occlusion is NOT the cause: a loaded Tauri webview keeps answering while minimized, occluded and
 * on another Space. `hide()` after load is the only remaining quiet path, and it is not
 * reproducible on every machine — so it is named as a candidate, never as a fact.
 *
 * The only thing observed here is `hidden === true`; the hidden-before-load ORDERING is never
 * observed. So this ranks the causes and asserts none of them: a diagnostic that names the wrong
 * cause is worse than a bare timeout, because the bare timeout at least sends the reader looking.
 *
 * The advice is ADDED, never substituted — the original fact still leads — and only for a runtime
 * that can actually suffer it.
 */

/**
 * What the page told us about its shell, via PAGE_HEALTH. Undefined before the first report.
 *
 * An alias of core's AppRuntime rather than a second list of the same three strings: the SDK reports
 * this value, so it is a wire value, and two independent spellings of it is how one side gains a
 * runtime the other silently refuses to recognise.
 */
// A string, not only `AppRuntime`: a realm that a host registered (`registerRealm`) reports a name
// with the extension prefix, and the session keeps it. Compare with `AppRuntime` values or ask
// `realmOf`; do not list the names again.
export type PageRuntime = string;

interface TimeoutContext {
  url: string;
  /** The page's own last visibility report. */
  hidden: boolean;
  /** Reported by the SDK. A URL cannot distinguish a Tauri dev server from a plain localhost app. */
  runtime?: PageRuntime;
  /** ms since ANY inbound message from the SDK. Small = the page is demonstrably still running. */
  lastSeenMs?: number;
  /** True for a tab Reticle leased: no person looks at it, and nothing puts it in the background. */
  leased?: boolean;
}

/**
 * Inbound silence beyond this means the page may genuinely be wedged; inside it, the SDK has spoken
 * recently enough that "the page is hung" is provably the wrong story. A page that is streaming
 * events is executing JavaScript by definition.
 */
const RECENTLY_HEARD_MS = 2000;

const ONE_WAY_ADVICE =
  'The page is ALIVE — the SDK last reported to the bridge %MS%ms ago — but it is not answering ' +
  'commands. A page that is still sending is executing JavaScript, so it is not hung, hidden or ' +
  'suspended: messages are getting OUT and not back IN. Look at the bridge→page direction (a socket ' +
  'replaced mid-session, a proxy buffering one way) rather than at your app.';

const HIDDEN_ADVICE =
  'The page last reported itself hidden, and this is a WKWebView (Tauri) window, so the webview is ' +
  'most likely not running the page at all. Two known causes, commonest first: (1) the window was ' +
  'hidden BEFORE its first page load — a webview that has never been presented never loads, so park ' +
  'it from `on_page_load` instead of `setup` (see `reticle_tauri::on_page_load`, which does this for ' +
  'RETICLE_HEADLESS=1). (2) the window was hidden after load and then went quiet — that has been ' +
  'observed on a hidden macOS WKWebView after a pause, even though capture still works; park it ' +
  'off-screen rather than calling hide. If neither fits, the page is reachable but not executing, ' +
  'which is worth reporting.';

/**
 * A hidden page in an ordinary browser. Its frames and timers are throttled, so a command can time
 * out while the SDK keeps reporting in, which is exactly the state ONE_WAY_ADVICE reads as a
 * transport fault. Sending the agent to debug its own network there costs attempts and finds
 * nothing (#1416): the way out is a tab nobody else is looking at, which a lease is.
 */
const HIDDEN_TAB_ADVICE =
  'The page last reported itself hidden: it is a background tab, and the browser throttles a hidden ' +
  "tab's frames and timers, so commands can time out while the page still reports in. This is not a " +
  `network fault. Bring the tab to the front, or drive a tab Reticle owns: ${ReticleTool.LEASE} ` +
  '{ action: "acquire", url: "%URL%" }.';

/**
 * True only when the SDK REPORTED an ordinary browser tab. Not guessed from the URL: a Tauri or
 * Electron dev server is http://localhost too, and an older SDK that omits the runtime would turn a
 * hidden desktop window into "bring the tab forward", which addresses nothing there.
 */
function isWebTab(context: TimeoutContext): boolean {
  return AppRuntime.WEB === context.runtime;
}

/** True when this session is a WebKit desktop shell — the only runtime that suffers this. */
function isWebKitDesktop(context: TimeoutContext): boolean {
  if (realmOf(context.runtime).usesWebKit) return true;
  // A `tauri://` origin is unambiguous even before the first health report lands.
  if (context.runtime !== undefined) return false;
  return isOpaqueOrigin(context.url) && context.url.startsWith('tauri:');
}

/**
 * The first words of the advice for a desktop app (the computer realm, `app://<name>/`). A desktop
 * app is not a tab: nothing throttles it, and a lease is no way round it. The recovery table keys
 * on these words (error-recovery.ts).
 */
export const DESKTOP_TIMEOUT_LEAD = 'The desktop app did not answer in time.';
const DESKTOP_TIMEOUT_ADVICE =
  `${DESKTOP_TIMEOUT_LEAD} A first capture or a first read of a large window can take longer: ` +
  'retry once. If it repeats, the app is busy or waits for the person (a dialog, a sheet), or the ' +
  'system no longer lets Reticle read it (Accessibility, Screen Recording).';
const DESKTOP_PROTOCOL = 'app:';

/**
 * The first words of the advice for a leased tab (#2781). Reticle owns that tab: it is never in the
 * background, so "bring it to the front" and "lease a tab" both address nothing. A frozen page that
 * stopped answering was told exactly that. The recovery table keys on these words.
 */
export const LEASED_TIMEOUT_LEAD = 'The leased tab did not answer in time.';
const LEASED_TIMEOUT_ADVICE =
  `${LEASED_TIMEOUT_LEAD} Reticle owns this tab, so it is not in the background and no person can ` +
  "bring it forward. The page's own code is busy or stopped: a long synchronous task, a frame that " +
  'does not answer, or a renderer that crashed.';

export function commandTimeoutMessage(
  name: string,
  timeoutMs: number,
  context: TimeoutContext,
): string {
  const base = `command '${name}' timed out after ${String(timeoutMs)}ms`;
  if (context.url.startsWith(DESKTOP_PROTOCOL)) {
    return `${base}. ${DESKTOP_TIMEOUT_ADVICE}`;
  }
  if (true === context.leased) {
    return `${base}. ${LEASED_TIMEOUT_ADVICE}`;
  }
  // A hidden WEB tab first, before the recently-heard branch: a background tab keeps reporting in
  // while its throttled frames miss the command, so "heard recently" is expected there and says
  // nothing about the transport. Desktop shells keep the order below unchanged.
  if (context.hidden && isWebTab(context)) {
    return `${base}. ${HIDDEN_TAB_ADVICE.replace('%URL%', context.url)}`;
  }
  // Checked FIRST, and it overrides the visibility story: a page that was heard from moments ago is
  // executing JavaScript, so "hidden, hung or never presented" cannot be the explanation whatever
  // `hidden` says. Deduced from the invariant, not from a measured incident — the Tauri case that
  // prompted it turned out to go fully silent instead, which this branch correctly does not claim.
  const heard = context.lastSeenMs;
  if (heard !== undefined && heard <= RECENTLY_HEARD_MS) {
    return `${base}. ${ONE_WAY_ADVICE.replace('%MS%', String(heard))}`;
  }
  if (!context.hidden || !isWebKitDesktop(context)) return base;
  return `${base}. ${HIDDEN_ADVICE}`;
}
