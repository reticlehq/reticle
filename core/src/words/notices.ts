/**
 * Human-facing HUD/notice copy that crosses the wire to the panel or surfaces on tool results.
 * Kept apart from the wire enums in constants.ts so the prose can grow without bloating that file.
 */

/**
 * Tone of a PRESENTER push, rides the command as optional `tone`. Lets the panel tell apart the ways
 * a session can stop, so the human on the browser always knows the agent's mode:
 * calm — a normal, human/agent-driven end ("done").
 * waiting — the agent finished its turn / went idle; it will resume on your next message.
 * ask — the agent is blocked and needs your input to continue (carries the question as text).
 * warn — the agent stopped unexpectedly (crashed / disconnected) — switch to your terminal.
 */
export const PresenterTone = {
  CALM: 'calm',
  WAITING: 'waiting',
  ASK: 'ask',
  WARN: 'warn',
} as const;
export type PresenterTone = (typeof PresenterTone)[keyof typeof PresenterTone];

/** Narrow an unknown wire value to a PresenterTone (defaults handled by the caller). */
export function isPresenterTone(value: unknown): value is PresenterTone {
  return (
    value === PresenterTone.CALM ||
    value === PresenterTone.WAITING ||
    value === PresenterTone.ASK ||
    value === PresenterTone.WARN
  );
}

/**
 * Surfaced on observe/network/console results once the event ring buffer has evicted anything (age
 * or size cap). Converts a silent false negative into an honest one: a "no such event" answer after
 * eviction may be "I dropped the evidence", not "it never happened" — widen the buffer / grade
 * sooner. Rides in a `buffer` block only when `dropped > 0` (silence ⇒ nothing lost).
 */
export const BUFFER_EVICTION_WARNING =
  'event buffer evicted older events (age/size cap): a negative result here may be a false negative; the evidence may have expired. Grade sooner or widen the buffer.';

/**
 * Thrown when a tool needs a live browser session and none is connected. Names the #1 real cause in a
 * multi-repo / multi-agent setup — a PORT MISMATCH between the app's SDK and the daemon — so the agent
 * checks the wiring instead of only the "is the SDK enabled?" dead end.
 *
 * It used to end by naming `reticle_wait_ready`, which is retired (see RETIRED_FROM_SURFACE) and
 * answers `unknown tool`. This is the most-thrown error in the product — `resolve` raises it on
 * every tool call while nothing is connected — so the one sentence carrying the ACTION sent the
 * reader to a tool that does not exist, at the moment they had least idea what to do next.
 *
 * `reticle_sessions` is the live answer and a strictly better one: it returns the ranked diagnosis
 * (which of the causes above this actually is, plus the port scan and a next action) rather than
 * blocking and telling you nothing. It is the same tool `#unknownSessionError` already points at,
 * so the two no-session paths now agree.
 */
export const NO_SESSION_CONNECTED_ERROR =
  "no browser session connected. Two things to check: (1) your app is running with @reticlehq/browser enabled, and (2) it points at THIS daemon's port — a mismatch between the port the app dials (the build plugin's reticle({ port }), or RETICLE_PORT when the dev server started) and the daemon's port is the usual cause. Call reticle_session { action: \"list\" } for the diagnosis — it names which of these it is, and what to do next — rather than retrying this call.";

/**
 * The one call that starts a session, added to every no-session refusal. `reticle_navigate` with an
 * absolute URL opens a lease on the app when nothing is connected, so the agent does not stop at
 * the diagnosis.
 */
export const NO_SESSION_NAVIGATE_FIX =
  ' To start a session now, call reticle_navigate with the absolute URL of the app, for example ' +
  '{ url: "http://localhost:3000/" }. Reticle opens the app in its own browser tab. Nothing in ' +
  'the project changes.';

/** Said on a `reticle_navigate` result that opened a lease because no session was connected. */
export const SESSION_STARTED_NOTE =
  'No session was connected, so Reticle opened this URL in a new leased browser tab. Use the ' +
  'sessionId of this result. Release the lease with reticle_lease { action: "release" } when you ' +
  'are done.';

/** A relative URL with no session: nothing names the app, so the refusal names the absolute form. */
export function relativeUrlNoSession(path: string, origin: string): string {
  const absolute = new URL(path, origin).toString();
  return (
    ` The URL "${path}" is relative, and no tab is open to resolve it against. Call ` +
    `reticle_navigate with the absolute URL, for example { url: "${absolute}" }, and Reticle ` +
    'opens a session on it.'
  );
}

/**
 * Explains an unconfirmed navigation that did reconnect, but at a different URL.
 *
 * The URL itself is supplied by the navigation result as `landedOn`; this constant keeps the
 * surrounding explanation on the core wire-copy side rather than embedding it in the server tool.
 */
export const NAVIGATION_REDIRECT_NOTE =
  'The navigation arrived, but the browser landed at a different URL. The app may have redirected the navigation, for example because authentication or another route guard changed the destination.';

/** Surfaced on act/assert results when the target tab is throttled. */
export const THROTTLED_WARNING =
  'tab throttled; timer/rAF/pointer gestures may silently no-op; refocus before driving';

/**
 * Prefixed onto a wait/assert miss when the session is throttled. A background tab is starved by
 * the browser, so a timeout there is not evidence the UI is absent — it may never have rendered.
 * `inconclusive` on the verdict (this string) is what stops that miss being graded as a product
 * failure. The CLI escape hatch is named second; an MCP-only agent has no shell.
 */
export const THROTTLED_STARVED_NOTE =
  'this tab is throttled and has not rendered; a miss here is not evidence the UI is absent. ' +
  'Bring its window to the front and retry. A web tab can instead be driven in a scriptable context: ' +
  'reticle_run { tool: "reticle_lease", args: { action: "acquire", url } } ' +
  '(the human can run `reticle drive <url>` if they have a shell). Never for a desktop app: a lease ' +
  "is a browser, with none of the app's IPC.";

/**
 * Carried by a `console absent` pass whose window starts where the SDK attached.
 *
 * The console channel does not exist until `installConsole` patches `console`, and the documented
 * Next.js install connects through a dynamic import inside a `useEffect` — so a `console.error`
 * fired during first render is never captured. Not evicted, permanently invisible: a reporter
 * proved it with a control, and the same error fired from a click seconds later IS captured.
 * Meanwhile the response said the observation "ran and found none, which is a result, not a missing
 * reading", which is the opposite of true for that stretch of the page's life.
 *
 * Same shape and same argument as PRE_ATTACH_CAVEAT one channel over, and the same deliberate
 * restraint: the grade is NOT downgraded. A clean console is the finding this oracle exists to
 * make, and turning every startup window into `unknown` would retire the check rather than fix it.
 * What changes is only what the pass CLAIMS.
 */
export const CONSOLE_ATTACH_NOTE =
  'this window starts where the SDK attached, and the console channel does not exist until then — ' +
  'anything logged during first render (or before a dynamically-imported connect ran) was never ' +
  'captured, so a clean read here cannot tell a silent page apart from one that logged before ' +
  'anything was watching; drive the page and re-check, or assert on what the error produces';

/**
 * Pushed to the panel when the last agent's MCP connection drops — the agent (any of
 * Codex/OpenCode/Claude/Hermes) has stopped or is waiting on you. Tells the human, who is
 * on the browser, that control is back on the terminal so a typed prompt isn't silently lost.
 */
export const AGENT_STOPPED_NOTICE = 'Agent stopped — switch to your terminal to continue.';

/**
 * Prefixes any human notes typed into the panel but not yet read when the session ends — folded into
 * the end banner so a prompt sent in the death-race (agent stops mid-keystroke) is surfaced back to
 * the human, copyable, instead of vanishing into a dead inbox.
 */
export const UNDELIVERED_NOTES_LABEL = 'Undelivered (paste into your terminal):';

/** Panel notice when the agent yields after finishing its turn (reticle_yield mode:'waiting'). */
export const AGENT_WAITING_NOTICE =
  'Agent finished its turn — your move. Continue in your terminal.';

/** Panel notice prefix when the agent is blocked on you (reticle_yield mode:'ask'); the question follows. */
export const AGENT_ASK_NOTICE = 'Agent needs your input — answer in your terminal';
/** The same, when the agent's question is on a card in the page: the answer goes there. */
export const AGENT_ASK_CARD_NOTICE = 'The agent asked you a question — answer on the card';

/**
 * Returned by `reticle_session` yield/end when the turn ends with no browser session connected.
 *
 * Ending a turn is not an operation on a tab. The agent is reporting that it has stopped driving,
 * and that is true whether or not anything was ever connected — so refusing it made the agent fail
 * a call it was told is MANDATORY, on the most common state a session is in. Reported agents skip
 * yield entirely and note the gap in prose, which is the outcome this notice exists to remove.
 *
 * Said back to the caller rather than swallowed, so "the panel showed nothing" is a fact the agent
 * can put in its report instead of an absence it has to infer.
 */
export const YIELD_WITHOUT_SESSION_NOTE =
  'No browser session was connected, so there was no panel to update. The turn end was still ' +
  'recorded. If you expected an app to be attached, that is the thing to look into.';

/**
 * What leasing COSTS, said once and appended to every recommendation that offers it.
 *
 * A lease is a separate pooled context. It is the highest-value path in the product for autonomous
 * work — and it is invisible to the person sitting in front of the app, because the HUD lives in
 * THEIR tab. Recommending it without saying so produced exactly the failure it invites: an agent
 * took the advice, drove fifteen calls into a context nobody could see, and the developer watching
 * an empty HUD asked why nothing was running. The product looked broken while working correctly.
 *
 * The tradeoff is the whole content of the hint. An agent that knows a human is watching should
 * spend a slower tab to stay visible; one working alone should lease and not think about it.
 */
export const LEASE_IS_INVISIBLE_NOTE =
  'note that a lease is a SEPARATE context: the human watching this tab sees nothing of what you do there, so prefer this tab while someone is following along';

/**
 * A tab that is HIDDEN — backgrounded, or in another window.
 *
 * The genuinely risky case, and the one this recommendation was written for. A background tab has
 * its timers and rAF clamped hard, so synthetic events can land on a page that never advances, and
 * Reticle cannot bring it to the front. Naming the limit is the honest move.
 *
 * Names the escape hatch the AGENT can take first (`reticle_lease` through `reticle_run`, since
 * lease is not on the default surface) and leaves `reticle drive` as the human-side equivalent: an
 * MCP-only agent has no shell, so a CLI sentence is advice it cannot follow.
 */
/**
 * A DESKTOP window that has gone to the background, which is a different problem with a different fix.
 *
 * The web answer — acquire a lease, or run `reticle drive <url>` — is unavailable here, and saying
 * it is worse than saying nothing: a lease opens a headless BROWSER context, while an Electron or
 * Tauri app's window IS the client, so a browser pointed at the same dev-server URL is a different
 * program with no main process, no preload and no Rust commands. The thing that works is bringing
 * the window forward.
 *
 * No `reticle_lease` and no `reticle drive` in this sentence, deliberately. Both are checked by test.
 */
export const DESKTOP_WINDOW_BACKGROUNDED =
  "this app window is in the background, and a backgrounded webview clamps its timers and rAF — a synthetic action can land on a page that never advances. Bring the app window to the front and retry. A lease is NOT the answer for a desktop app: it opens a browser context, which has none of this app's IPC or commands.";

export const HIDDEN_TAB_RECOMMENDATION =
  'tab hidden and may be un-focusable from here; timers and rAF are clamped in a background tab, so an action can land on a page that never advances. Refocus it, or acquire a guaranteed scriptable context yourself with `reticle_run { tool: "reticle_lease", args: { action: "acquire", url } }` (a human can equivalently run `reticle drive <url>`) — ' +
  LEASE_IS_INVISIBLE_NOTE;

/**
 * A tab that is NOT hidden but has gone quiet — the `throttled` flag without `hidden`.
 *
 * Worth being exact, because the flag's name oversells it: `throttled` is `hidden || stale`, and
 * stale only means no health heartbeat arrived inside the window. For a tab that is not hidden that
 * usually means nothing worse than a quiet page, and such a tab is very often driveable.
 *
 * Treating it as equivalent to hidden costs the drive for nothing: a throttled tab routinely takes
 * a sign-in and grades clean net verdicts with no retries, while advice to lease sends the agent
 * into a context the watching human cannot see.
 *
 * So this reports the uncertainty honestly — it MAY be slow, timing-sensitive work is what suffers —
 * and offers the precise instrument for that (`refuseWhenThrottled`) rather than a different
 * browser.
 */
export const THROTTLED_TAB_RECOMMENDATION =
  'tab is not hidden but has not reported health recently — usually a quiet page rather than a stuck one, and very often still driveable. This is also the tab a human can see, so try it first. Timing-sensitive work (animations, debounces, gestures) is what degrades: pass `refuseWhenThrottled: true` to refuse rather than act over events that may not land. Lease a separate context only if a drive here actually fails; ' +
  LEASE_IS_INVISIBLE_NOTE;

/**
 * @deprecated Use {@link HIDDEN_TAB_RECOMMENDATION} or {@link THROTTLED_TAB_RECOMMENDATION}.
 * Retained so an older consumer pinned to this name still compiles; it is the hidden-tab wording,
 * which is the case the single message was actually correct for.
 */
export const UNSCRIPTABLE_TAB_RECOMMENDATION = HIDDEN_TAB_RECOMMENDATION;
