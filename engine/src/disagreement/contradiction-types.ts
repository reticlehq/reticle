import type { Contradiction, ContradictionKind, ReticleEvent } from '@reticlehq/core';
import type { NoteFn } from '@/window/engine-host.js';
import type { DeclaredNetFailure, DeclaredRead } from '@/question/declared.js';

/**
 * What a contradiction IS, separated from the rules that find one.
 *
 * A leaf. Five sibling rules name these shapes to declare their own signatures, and all five had to
 * import them back out of `contradictions.ts` — the module that calls them. TypeScript erases those
 * imports, so nothing was ever wrong at runtime; the cycle was real to every tool that reads imports,
 * and it made the hunter look like the source of a vocabulary it only uses.
 */

/**
 * A contradiction emitted by one of THIS package's rules — the kind is closed.
 *
 * Widening `Contradiction.kind` to `string` for the consumer seam would otherwise have made every
 * emit site below accept a typo'd literal. This keeps them checked without closing the edge.
 */
// Re-exported here; the shape itself lives in core.
export type { Contradiction };

export type OwnContradiction = Contradiction & { kind: ContradictionKind };

export interface ContradictionOptions {
  /**
   * The signals of this session come from an observer outside the application, and not from the
   * application. True for a realm with no SDK in the subject: the application cannot send a
   * signal there, so a signal is never "the application saying so". The rule
   * `signal-without-consequence` does not apply then. Absent: the SDK is in the application, and
   * its signals are its own word.
   */
  signalsAreObserved?: boolean;
  /**
   * Somewhere to record a rule that threw while it ran. See engine-host.ts.
   *
   * Optional: leave it out and the crash is still collected and surfaced by `crashedRuleNotes`, it
   * just is not written down anywhere else.
   */
  note?: NoteFn;
  /** The action that opened this window, when one did. Enables the no-effect check. */
  action?: string | undefined;
  /**
   * The ref of the control the action was dispatched on.
   *
   * Lets `ui-advanced-request-failed` read what became of that control after its request failed:
   * rolled back, still pending, or moved on. Undefined keeps the window-wide reading. See
   * `targetFate`.
   */
  ref?: string | undefined;
  /**
   * Was the page HIDDEN while this window was recorded? Stated by the caller, which knows.
   *
   * A backgrounded tab has its rAF clamped, and the DOM observer flushes on rAF, so real mutations
   * are never emitted and the window looks silent when the app in fact rendered. Every
   * absence-derived rule then reads that silence as a fault.
   *
   * It has to be STATED rather than inferred from the window: `page.health` is a heartbeat every few
   * seconds and a crawl's per-control window is a few hundred milliseconds, so whether the marker
   * lands inside it is luck. The daemon already tracks this per session and reports it as
   * `throttled` on every tool response. Undefined means the caller cannot answer, and the guard stays
   * inert rather than silencing findings on a page that was fine.
   */
  pageHidden?: boolean | undefined;
  /**
   * Events from BEFORE the window, used only to LEARN — never reported on. Some disagreements are
   * with something the API stated earlier in the session, which an action-scoped window cannot
   * contain. See `findUnitMismatches` for the measured case this exists for.
   */
  prior?: readonly ReticleEvent[] | undefined;
  /**
   * Events from before the window that ONLY the read-server-fault rule reads, to tell a background
   * read that already failed the same way from one this action caused.
   *
   * Flow replay passes this and not `prior`: `prior` also feeds the silent-app rule and the learning
   * rules, and replay has no measurement for those. A poll that fails on every tick was reported
   * inside every replayed step, and a working journey read `unverifiable`.
   */
  failedReadsBefore?: readonly ReticleEvent[] | undefined;
  /**
   * Event time at which the action that opened this window was dispatched — the attribution floor.
   *
   * `duplicate-request` claims "one user action was performed", and that claim is only sound over ONE
   * action's window. `reticle_observe` takes a caller-supplied window that can be arbitrarily wide, so
   * two legitimate separate saves to the same endpoint read as a double submit — and the finding then
   * sat on every verdict for that tab. Undefined means nothing attributed the window to an action, and
   * the rule stays silent rather than accusing an app of something nobody can show it did.
   *
   * ponytail: a NET_REQUEST is stamped when it COMPLETED, so a write dispatched before the action and
   * landing after it counts as inside. Keying on the matching NET_PENDING would fix that; it has not
   * been worth the second index.
   */
  actionSince?: number | undefined;
  /**
   * When each action of the window started, earliest first (#2273). A sequence of two clicks that
   * each saved once and one click the app sent twice leave the same writes; only these starts tell
   * them apart. `duplicate-request` attributes each write to the last action that started at or
   * before it, and reports an action that landed two writes of one identity. Undefined means the
   * actions are not known, and the window is judged as one action.
   */
  actionStarts?: readonly number[] | undefined;
  /**
   * The act number the page reported for each action of the window, in `actionStarts` order, or
   * undefined when any action did not report one (#2818). When present, `duplicate-request` groups
   * the landed writes by the act each was stamped with (`ACT_SEQ_FIELD`) instead of by send time.
   */
  actionActs?: readonly number[] | undefined;
  /**
   * DOM mutations observed INSIDE the target's own subtree, as the act tool measured them.
   *
   * The no-effect check used to require a completely empty window, which is a statement about the
   * PAGE rather than about the action — and no real app has a quiet page. Measured on a shipments
   * console with a background event stream: clicking an inert heading produced `domMutatedWithin: 0`
   * and four ambient events (a scroll position, an unrelated store update, a perf sample), so the
   * window was not empty and the dead control went unreported. The user's framing of this is exact:
   * the DOM moving after an action is not evidence that the action moved it.
   *
   * Undefined means the caller did not measure it — the check then falls back to the empty-window
   * test, which is weaker but never wrong in the direction of a false accusation.
   */
  mutatedWithin?: number | undefined;
  /**
   * Requests the CALLER declared would fail, read off the oracle it wrote before acting.
   *
   * `ui-advanced-request-failed` cannot tell "the app swallowed the error and carried on" from "the
   * app rendered the error, which is the behaviour under test" — both are a moved DOM beside a
   * failed request. `failureAcknowledged` recovers the first from the app's own state, and an app
   * that renders its error straight into the DOM without touching a store defeats it.
   *
   * The declaration is the missing evidence, and it costs no new API: an agent verifying an error
   * path already writes `{ net, POST, /api/login, status: 500 }` into the predicate. Measured in the
   * field: every branch of a login error path (500, 401, 503) passed every declared clause and every
   * run still returned `verified: "no" / contradicted`, so error handling — empty states, offline
   * banners, 4xx/5xx messaging, lockouts — was the code least able to reach a green verdict and the
   * most worth verifying.
   *
   * Scoped as narrowly as it can be: it suppresses ONLY the heuristic rule that cannot see the
   * difference. A success signal fired over the declared failure still contradicts, and a server
   * fault blamed on the user is still misattributed — see the negative controls in
   * `contradictions.declared.test.ts`.
   */
  expectedFailures?: readonly DeclaredNetFailure[] | undefined;
  /**
   * The caller declared an on-screen consequence and it HELD in this window.
   *
   * `route-rendered-nothing` infers a blank destination from the absence of DOM events, and a
   * verdict that names it beside an element match — heading found, with its source file and line —
   * is a clause its own evidence disproves. Positive evidence outranks the absence it is inferred
   * from. Undefined/false leaves the rule exactly as it was, which is the case that catches a route
   * with no view.
   */
  renderProved?: boolean | undefined;
  /**
   * The caller declared a route, it HELD in this window, and it was not true before the action.
   *
   * `action-had-no-effect` infers a dead control from an empty window. A full navigation that the
   * SDK did not record leaves the window empty, and the passing route clause disproves the
   * inference. Undefined/false leaves the rule as it was, which is the case that catches a click on
   * an inert target.
   */
  routeProved?: boolean | undefined;
  /**
   * The document currently under observation, as the session derived it from its own event stream.
   *
   * Every rule below reasons about "the same window", and a window is scoped by time and by
   * ring-buffer capacity and by nothing else — so it can still hold the traffic of a page a full
   * navigation or a reload has already thrown away. Naming that traffic as the cause of an action
   * taken now is true about the bytes and false about the world.
   *
   * Undefined means nobody could say which document is current (an SDK too old to stamp one, a caller
   * with no session in hand), and the scoping then does nothing at all — `isSameDocument` treats
   * absence as current on both sides, so the engine behaves exactly as it did before this existed.
   */
  currentDocumentId?: string | undefined;
  /**
   * The edit epoch currently in force, as the session derived it from its own event stream.
   *
   * The edit-shaped half of `currentDocumentId`. A hot update replaces modules and re-renders inside
   * the SAME document, so the document id cannot see it and observations of code the agent has
   * already rewritten go on answering for it in silence.
   *
   * Undefined means nobody could say (an SDK too old to stamp one, a page with no hot-update channel,
   * a caller with no session in hand) and the scoping then does nothing at all — `isSameEditEpoch`
   * treats absence as current on both sides.
   */
  currentEditEpoch?: number | undefined;
  /**
   * The page under test, as the session last recorded it — the app's own origin, in URL form.
   *
   * The first-party/third-party axis. Every rule below asks "did the app disagree with itself", and
   * a failed analytics beacon is not the app: reported independently from several apps, any
   * analytics package installed was enough to grade a correct drive `contradicted`, and on one app
   * EVERY assertion came back that way forever, because it fires a branding call on page load. A
   * verdict field that answers "no" to everything has stopped being a verdict field.
   *
   * Third-party traffic is dropped here rather than reported at a lower severity, for the reason the
   * dev-tooling split is: the rules below would each have to learn to say it. The exclusion is never
   * silent — the URLs ride out in the same disclosure line the toolchain's do — and the calls
   * themselves are untouched in `reticle_network` and the event timeline.
   *
   * Undefined disables the axis, exactly as an undefined `currentDocumentId` disables the document
   * one: a caller that cannot say which page is under test gets the behaviour it had before this.
   */
  appOrigin?: string | undefined;
  /**
   * Same-origin endpoints the project declared the app fires on its own (`.reticle.json`
   * `background`). Dropped with the third-party traffic and disclosed the same way; empty or
   * undefined excludes nothing, because same-origin traffic is never guessed at.
   */
  background?: readonly string[] | undefined;
  /**
   * The traffic the assertion actually named — `urlContains` from each net clause, `''` for a clause
   * that named the whole channel.
   *
   * Used only by `duplicate-request`, to tell "the write you asked about fired twice" from "some
   * other endpoint is busy". Undefined disables the split and every duplicate is reported as it was
   * before, which is what a caller with no predicate (a bare `observe`) should get: with nothing
   * declared, nothing is unrelated.
   */
  namedNetUrls?: readonly string[] | undefined;
  /**
   * The store paths and signal names the caller's predicate named (#1531). A change to one of them
   * is the consequence the caller expected, so `action-had-no-effect` counts it as the action
   * doing something. Undefined means nothing was declared.
   */
  namedStatePaths?: readonly string[] | undefined;
  namedSignals?: readonly string[] | undefined;
  /**
   * Endpoints the assertion declared repeats on. A read (`net { repeatable: true }`, no `count`):
   * repeats on it are not a double submit, so `duplicate-request` skips it (#1353). A count
   * (`net { count: N }`): up to N landed writes there are the declared consequence, and only a
   * group with more is reported (#2273). A call matches when its URL contains `urlContains` and, if
   * the clause named a method, its method is that one: a repeatable GET never excuses a POST.
   * Nothing else reads it: the calls are still waited for and still counted.
   */
  repeatableNetUrls?: readonly DeclaredRead[] | undefined;
}
