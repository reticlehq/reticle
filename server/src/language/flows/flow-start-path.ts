/**
 * Replay's arrival at a flow's start page: navigate (or reload) before step 1, wait for the session
 * the SDK reconnects as, and say what happened when it does not. Also: a start page now shown in
 * another language than the recorded one.
 */

import {
  AnchorKind,
  DriftReason,
  EventType,
  ReplayStatus,
  ReticleCommand,
  SnapshotMode,
  type CommandResult,
  type FlowAnchor,
  type FlowFile,
  type FlowReplayResult,
  type ReticleEvent,
  type StartPageWait,
} from '@reticlehq/core';
import {
  declaredRoute,
  establishedState,
  fillRouteParams,
  isRoutePattern,
  onRoute,
  samePath,
  startPathBudgetMs,
  unmetRouteClaim,
} from './flow-journey.js';
import { asRecord } from '@reticlehq/core';
import {
  navigablePath,
  routeOfEvent,
  routeOfUrl,
} from '@reticlehq/engine/question/predicate/predicate-route.js';
import type { ArrivalClock } from '@/surface/tools/act/navigation/navigate-arrival.js';
import { carryReticleIdentity } from '@/surface/tools/lease-tools.js';
import { answerWithin, PAGE_ANSWER_MS } from '@/surface/tools/lease-readiness.js';
import type { PageLoad } from '@/portal/pool/page-requests.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import type { Session } from '@/portal/session/session.js';
import { anchorPrecondition, anchorQueryArgs } from './flow-step-runners.js';
import { queryRefs } from './replay.js';
import { refFor } from './flow-anchor.js';
import { waitForPredicate } from '@reticlehq/engine/question/predicate/predicate.js';
import { waitForReplayQuiet } from './flow-replay.js';
import { isDocumentGoneError } from '@/portal/session/facts/session-replaced.js';

/** The slice of a session the start-path logic reads: the live URL plus the event buffer. */
interface StartPathSession {
  url?: string;
  eventsSince(cursor: number): ReticleEvent[];
}

/**
 * The route the tab is on now: the last observed route.change, falling back to the pathname of the
 * session's own URL. The fallback matters — a tab that hard-loaded its page emits no route event
 * (the route observer only sees pushState/replaceState/popstate), but the HELLO url still names
 * where it sits, and without it a wrong-page replay reported plain drift with no hint at all.
 */
function currentPathOf(session: StartPathSession): string | undefined {
  const routes = session.eventsSince(0).filter((e) => e.type === EventType.ROUTE_CHANGE);
  const last = routes.at(-1);
  // pathname + search + hash, because `startPath` is compared against this and must stay NAVIGABLE.
  //
  // Reading the pathname alone made both sides `/` on a hash router — always "same path", so the
  // hint never fired however far the tab had drifted, on the router desktop renderers use by
  // default. Leaving the SEARCH out was the mirror defect: `startPath` keeps its query, so a flow
  // starting at `/admin/events/7?tab=wrap` never matched a tab sitting on exactly that, re-navigated
  // on every replay, and the re-navigation killed the session mid-flow.
  //
  // Comparing without the query instead would have been worse in the direction that matters. The
  // query usually decides what the page renders, so a tab on `?tab=summary` would read as "already
  // at `?tab=wrap`" and the replay would start on the wrong page with nothing saying so. Both sides
  // carry it, which keeps a real difference visible and stops the false one.
  // Reticle's own params dropped, as the recording drops them from `startPath` (#1411).
  const observed = last === undefined ? undefined : routeOfEvent(last);
  if (observed !== undefined) {
    return navigablePath(observed);
  }
  if (session.url === undefined) {
    return undefined;
  }
  const fromUrl = routeOfUrl(session.url);
  return fromUrl === undefined ? undefined : navigablePath(fromUrl);
}

/**
 * When a flow records the page its journey started on (`startPath`) and the tab is currently on a
 * different route, step 1 drifts for a reason that has nothing to do with the app regressing — the
 * anchor simply isn't on this page yet. Detect that so the decision says "navigate there first"
 * instead of a mystifying "a step no longer matches". Returns undefined when the routes agree or the
 * current route is unobservable — never a false alarm. Replay normally never gets here on a
 * wrong page (arriveAtStartPath navigates before step 1); this is the fallback when navigation
 * was refused. A page that never reconnected is reported as unverifiable before step 1.
 */
export function startPathMismatchHint(
  flow: FlowFile,
  session: StartPathSession,
): string | undefined {
  const startPath = flow.startPath;
  if (startPath === undefined || 0 === startPath.length) {
    return undefined;
  }
  const current = currentPathOf(session);
  if (current === undefined || samePath(current, startPath)) {
    return undefined;
  }
  return `this flow's journey starts on ${startPath} but the tab is on ${current} — navigate there (reticle_navigate { url: "${startPath}" }), then replay`;
}

/** How often replay looks for the SDK on the start page; how long is `startPathBudgetMs`. */
const START_PATH_POLL_MS = 100;
/**
 * How long replay keeps waiting past the step budget while the page says it is still loading
 * (#1705). The bound keeps a page that never finishes from holding the replay forever.
 */
const START_PATH_LOADING_CAP_MS = 30_000;

/** What a page said when replay asked whether it is still loading. */
const LoadAnswer = {
  LOADING: 'loading',
  LOADED: 'loaded',
  /** It did not answer in time. A script can block the page (#2155). */
  NO_ANSWER: 'no-answer',
} as const;
type LoadAnswer = (typeof LoadAnswer)[keyof typeof LoadAnswer];

/**
 * A probe that says whether the page is still loading: a plain boolean, or the page's state with
 * the request that keeps it loading. See `startPageLoadingProbe`.
 */
export type LoadingProbe = () => Promise<boolean | PageLoad>;

/** What one question to the page found. */
interface Asked {
  answer: LoadAnswer;
  /** The method and path of the request that keeps the page loading, when the probe names one. */
  openRequest?: string;
  /** The page's renderer crashed: it loads nothing, and replay stops waiting for it. */
  crashed?: true;
}

const NO_ANSWER: Asked = { answer: LoadAnswer.NO_ANSWER };

/**
 * Ask the page once whether it is still loading. Never rejects.
 *
 * The probes say themselves whether a failed question means a closed page or a navigation
 * (`pageLoadingOrFetching`). A probe that still rejects cannot say anything about the page, and it
 * counts as loaded, so it can only end the wait, never stretch it (#1705).
 */
function askPage(probe: LoadingProbe): Promise<Asked> {
  return Promise.resolve()
    .then(probe)
    .then(
      (said): Asked => {
        const state: PageLoad = 'boolean' === typeof said ? { loading: said } : said;
        if (true === state.crashed) {
          return { answer: LoadAnswer.LOADED, crashed: true };
        }
        if (!state.loading) {
          return { answer: LoadAnswer.LOADED };
        }
        return state.openRequest === undefined
          ? { answer: LoadAnswer.LOADING }
          : { answer: LoadAnswer.LOADING, openRequest: state.openRequest };
      },
      (): Asked => ({ answer: LoadAnswer.LOADED }),
    );
}

/**
 * The reason the wait ended that the page's loading gives; undefined when the page did not delay
 * the wait. The caller puts its own older reason after it.
 */
export function loadingLostHint(outcome: {
  stillLoading: boolean;
  unanswered: boolean;
  openRequest?: string;
  crashed?: true;
}): string | undefined {
  if (true === outcome.crashed) {
    return PAGE_CRASHED_REASON;
  }
  if (outcome.unanswered) {
    return PAGE_UNANSWERED_REASON;
  }
  if (!outcome.stillLoading) {
    return undefined;
  }
  if (outcome.openRequest === undefined) {
    return 'The page was still loading when replay stopped waiting: its document did not finish loading';
  }
  return (
    `The page was still loading when replay stopped waiting: a request was still open ` +
    `(${outcome.openRequest}). A request that never ends, such as a long poll or a stream, keeps ` +
    'a page loading, and that page may never connect'
  );
}

/** Why a page whose renderer crashed did not connect. The older reasons do not apply to it. */
const PAGE_CRASHED_REASON =
  'The page crashed: its renderer stopped, and a crashed page does not recover. Start the ' +
  'command that opened the browser again, then replay';

/** Why the wait ended on a page that did not answer the last question in time. */
const PAGE_UNANSWERED_REASON =
  'The page did not answer in time when replay asked whether it was still loading. A busy page ' +
  'can answer late, and a script in an endless loop never answers';

/** The older reason for a start page that did not connect: a slow first compile, or a slow tab. */
const SLOW_START_REASON =
  'A dev server that compiles on the first load can take longer than that: raise the wait with ' +
  '`timeoutMs` on step 1 or `signalTimeoutMs` in the flow file, then replay. A backgrounded tab ' +
  'can also be slow: bring it to the front';

const REAL_ARRIVAL_CLOCK: ArrivalClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * The session `oldId` denotes right now — itself, or the tombstone successor `resolve` rebinds to
 * after a full-document navigation. A different instance proves the SDK reconnected even when the
 * app redirected to another route. Keyed to the navigated tab's own identity on purpose: matching
 * "any session at the target page" could hand replay an unrelated tab already sitting there.
 */
function arrivedSuccessor(
  sessions: SessionManager,
  oldId: string,
  target: string,
  /** The handle that issued the navigation. */
  issuedBy: object,
  isReload: boolean,
): { session: Session; matches: boolean } | undefined {
  try {
    const candidate = sessions.resolve(oldId);
    // A reload can return the dying handle on the same path. Compare instances, not ids: a leased
    // tab can reconnect under the same id. A redirect counts only on a new instance.
    if (isReload && candidate === issuedBy) {
      return undefined;
    }
    const path = currentPathOf(candidate);
    if (path === undefined) {
      return undefined;
    }
    const matches = samePath(path, target);
    // A still-connected old tab on the wrong route is not a redirected successor.
    return matches || candidate !== issuedBy ? { session: candidate, matches } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the tab is on `path` already, whatever the query on either side.
 *
 * A `navigate` step to such a URL loads the same path again. The page that asked for the load still
 * answers on that path until it unloads, so it must not count as the page that arrived (#2526).
 */
export function onPathAlready(session: StartPathSession, path: string): boolean {
  const current = currentPathOf(session);
  if (current === undefined) {
    return false;
  }
  return samePath(current, path);
}

/**
 * Can step 1 start from where the tab already is?
 *
 * A route mismatch is NOT on its own a reason to navigate. The condition worth a page load is that
 * the first anchor is not reachable from here — and a flow whose first anchor lives somewhere
 * persistent (a sidebar, a header, a nav rail) is reachable from every route.
 *
 * Navigating anyway is expensive in the one direction that matters: a full page load tears the
 * session down and brings the app back COLD, which for a flow recorded after signing in is the
 * login screen. Step 1 then reports its anchor missing and blames a file that is completely fine.
 * A best-effort step that can leave the caller WORSE off than skipping it is not best-effort.
 *
 * Unresolvable either way (no anchor we can query, a failed query) reads as "cannot tell", and the
 * navigation goes ahead — the pre-existing behaviour, and the safe direction for a check whose whole
 * job is to avoid making things worse.
 */
async function firstStepResolvesHere(
  session: { command(name: string, args?: Record<string, unknown>): Promise<CommandResult> },
  flow: FlowFile,
): Promise<boolean> {
  const first = flow.steps?.[0];
  if (first === undefined) {
    return false;
  }
  const args = anchorQueryArgs(first.anchor);
  if (null === args) {
    return false;
  }
  try {
    // THE control the recording meant, by the same rule replay applies to the step: one match, or
    // the recorded position among exactly as many namesakes. A name that also appears elsewhere
    // (30 "Edit" links on another page, 10 where the flow was recorded) is not "step 1 starts here".
    return (
      refFor(first.anchor, queryRefs(await session.command(ReticleCommand.QUERY, args))) !==
      undefined
    );
  } catch {
    return false;
  }
}

/** An anchor that is the app's own name for one control (a testid, a component): the same on every page. */
function namesTheControl(anchor: FlowAnchor | undefined): boolean {
  return AnchorKind.TESTID === anchor?.kind || AnchorKind.COMPONENT === anchor?.kind;
}

/** What replay learned on its way to step 0. Both fields absent = the tab was left exactly as it was. */
export interface StartPathArrival {
  /** The successor session replay must continue on. Absent when nothing was navigated, or arrival timed out. */
  session?: Session;
  /** Set when the RESET itself is why step 1 cannot start — the reason a step-1 red is not drift. */
  resetCost?: string;
  /** Set when the tab was sent away and nothing reconnected: the old handle will never answer (#1129). */
  lost?: string;
  /** A live successor arrived on a different route, so replay must not use the dead old handle. */
  redirected?: string;
  /** Set when the page's loading kept replay waiting past the step budget. */
  wait?: StartPageWait;
  /** Set when the flow declares a route and replay could not put the tab on it: nothing may run (#2034). */
  unreached?: string;
}

/** The replay result, with how long replay waited for its start page when that went past the budget. */
export function withStartPageWait<R extends FlowReplayResult>(
  result: R,
  arrival: StartPathArrival,
): R {
  return arrival.wait === undefined ? result : { ...result, startPageWait: arrival.wait };
}

/** The `wait` an outcome carries, ready to spread into an arrival. */
function waitOf(outcome: { wait?: StartPageWait }): { wait?: StartPageWait } {
  return outcome.wait === undefined ? {} : { wait: outcome.wait };
}

/*
 * The page each tab was on when its last replay ended, by session id. A page load gives the tab a
 * new id, so an entry still matches only when nothing loaded since: the query on that page is what
 * the last flow left, not what the caller chose.
 * ponytail: one entry per replayed tab, never pruned; prune on session close if tabs ever churn.
 */
const leftByReplay = new Map<string, string>();

/** Record where a replay left the tab, so the next reset does not keep that flow's query. */
export function noteReplayEnded(session: StartPathSession & { id: string }): void {
  const path = currentPathOf(session);
  if (path !== undefined) {
    leftByReplay.set(session.id, path);
  }
}

/**
 * Replay's half of the FlowFile contract: put the tab on the flow's `startPath` before step 1, and
 * RELOAD it if it is already there.
 *
 * The reload is the state contract. Replaying "add a task" twice against a tab nobody reset gives
 * the second run a world the recording never saw, and its assertions then describe the first run
 * rather than the app. Our own `replay-determinism.mjs` has always refreshed before every run — the
 * determinism we measured was never the determinism a user got.
 *
 * `requires` is the declared opt-out, and its first caller. A flow that says it starts from state
 * another flow established is the one flow a page load would destroy, so it is never reset — here
 * or from the wrong page. Silence is not an opt-out: a flow that depends on leftovers without
 * saying so is a flow whose green means nothing on a fresh machine, and CI is a fresh machine.
 *
 * A route in `requires` is not an opt-out. It is the page the flow needs, and replay goes there:
 * see `arriveAtDeclaredRoute`. A suite ran such a flow on the page the previous flow left open,
 * and its anchors then failed, or matched ambiguously, on an unrelated page (#2034).
 *
 * A full-page load tears down the session socket, so the navigation must happen here — before any
 * step runs — and the replay continues on the session the SDK reconnects as (found via the same
 * tombstone rebind that lets `resolve(oldId)` answer after any navigation). Best-effort by design:
 * when the flow carries no startPath, the current route is unobservable, or navigation is refused,
 * replay proceeds on the connected session. A missing successor stops before step 1; a redirect
 * continues on the live successor with a route-specific hint.
 */
export async function arriveAtStartPath(
  sessions: SessionManager,
  session: StartPathSession & {
    id: string;
    command(name: string, args?: Record<string, unknown>): Promise<CommandResult>;
  },
  flow: FlowFile,
  timeoutMs: number = startPathBudgetMs(flow),
  clock: ArrivalClock = REAL_ARRIVAL_CLOCK,
  /** Whether the tab is still loading: see `startPageLoadingProbe`. Absent: replay cannot ask. */
  stillLoading?: LoadingProbe,
  loadingCapMs: number = START_PATH_LOADING_CAP_MS,
): Promise<StartPathArrival> {
  const move: MoveOptions = {
    timeoutMs,
    clock,
    loadingCapMs,
    ...(stillLoading === undefined ? {} : { stillLoading }),
  };
  const route = declaredRoute(flow);
  if (route !== undefined) {
    return arriveAtDeclaredRoute(sessions, session, flow, route, move);
  }
  const target = flow.startPath;
  if (target === undefined || 0 === target.length) {
    return {};
  }
  const current = currentPathOf(session);
  if (current === undefined) {
    return {};
  }
  // The declared opt-out, both directions. See above.
  if (0 < establishedState(flow).length) {
    return {};
  }
  const here = samePath(current, target);
  // A route mismatch that step 1 can start from anyway is not worth a page load: navigating away
  // from a persistent anchor could only hurt, and did. Arriving is the goal; resetting a tab that is
  // ALREADY here is a different decision, taken above, and this must not override it.
  // Only for an anchor that names the control itself (a testid, a component): a role and a name
  // found on another page can be that page's own control, and step 1 then acts on the wrong one.
  if (
    !here &&
    namesTheControl(flow.steps?.[0]?.anchor) &&
    (await firstStepResolvesHere(session, flow))
  ) {
    return {};
  }
  // A refused navigation left the tab untouched, and replay goes on with the connected session.
  return (await moveTo(sessions, session, flow, target, here, current, move)) ?? {};
}

/** How long and how replay waits for the page it navigates to. */
interface MoveOptions {
  timeoutMs: number;
  clock: ArrivalClock;
  stillLoading?: LoadingProbe;
  loadingCapMs: number;
}

type StartPathSessionWithCommands = StartPathSession & {
  id: string;
  command(name: string, args?: Record<string, unknown>): Promise<CommandResult>;
};

/**
 * Navigate (or reload, when `here`) to `target` and say what came back. Undefined when the tab was
 * not moved at all: no usable base URL, or the browser refused the navigation.
 */
async function moveTo(
  sessions: SessionManager,
  session: StartPathSessionWithCommands,
  flow: FlowFile,
  target: string,
  here: boolean,
  current: string,
  move: MoveOptions,
): Promise<StartPathArrival | undefined> {
  let destination: string;
  try {
    // startPath is a pathname (a host belongs to the machine, not the journey) — resolve it
    // against the tab's own URL to get something the browser can be sent to. Already HERE, the
    // reset reloads the page the tab is on: `samePath` ignored a query the flow did not record, and
    // navigating to `target` would strip it, so the replay would test a different page than the one
    // it just agreed it was on. A query that the last replay left is not kept: it is the previous
    // flow's state, and keeping it gave the next flow a filtered page that it never recorded.
    const keepQuery = here && leftByReplay.get(session.id) !== current;
    destination = new URL(keepQuery ? current : target, session.url).toString();
  } catch {
    return undefined; // no usable base URL — nowhere to navigate from
  }
  // Measured either side of the reset, and only when the reset is a reload: reachable before and
  // gone after is the reload's doing, not the flow file's. Without this, an app holding its session
  // in memory comes back signed out and step 1 blames a component that is completely fine.
  const resolvedBefore = here && (await firstStepResolvesHere(session, flow));
  const outcome = await navigateAndAwait(
    sessions,
    session,
    destination,
    target,
    move.timeoutMs,
    move.clock,
    {
      isReload: here,
      ...(move.stillLoading === undefined ? {} : { stillLoading: move.stillLoading }),
      loadingCapMs: move.loadingCapMs,
    },
  );
  if ('lost' === outcome.kind) {
    // The new reason first, then the older one. A crashed page is not slow.
    const hint = loadingLostHint(outcome);
    const reasons = true === outcome.crashed ? [hint] : [hint, SLOW_START_REASON];
    const why = reasons.filter((reason): reason is string => reason !== undefined).join('. ');
    return {
      lost:
        `replay ${here ? 'reloaded' : 'navigated to'} ${target} before step 1 and no page was connected ` +
        `after ${String(outcome.waitedMs)}ms, so the session it was driving is gone and nothing ran. ${why}`,
      ...waitOf(outcome),
    };
  }
  if ('refused' === outcome.kind) {
    return undefined;
  }
  // The SDK can reconnect while the app still loads the first control. Even the reset
  // check below would mistake a slow render for state that the reload discarded.
  await waitForReplayQuiet(outcome.session, waitForPredicate);
  if ('redirected' === outcome.kind) {
    const path = currentPathOf(outcome.session) ?? 'another route';
    return {
      session: outcome.session,
      redirected: `replay ${here ? 'reloaded' : 'navigated to'} ${target} before step 1, but the tab reconnected on ${path}. Check the redirect or sign in before replaying`,
      ...waitOf(outcome),
    };
  }
  const arrived = outcome.session;
  if (!resolvedBefore || (await firstStepResolvesHere(arrived, flow))) {
    return { session: arrived, ...waitOf(outcome) };
  }
  return {
    session: arrived,
    resetCost: resetCostHint(flow, target),
    ...waitOf(outcome),
  };
}

/**
 * The arrival for a replay that continues at a step and so does not move the tab. A declared route
 * claim must still hold where the tab is, as it did when it was a precondition the run checked.
 */
export function routeClaimsWhereTheTabIs(
  flow: FlowFile,
  session: StartPathSession,
): StartPathArrival {
  const route = declaredRoute(flow);
  if (route === undefined) {
    return {};
  }
  const current = currentPathOf(session);
  const unmet =
    current === undefined
      ? 'replay cannot see which page it is on'
      : unmetRouteClaim(flow, current);
  if (unmet === undefined) {
    return {};
  }
  return {
    unreached: unreachedReason(route, current, `replay continues mid-flow there, and ${unmet}`),
  };
}

/**
 * Replay's arrival for a flow that declares the route it needs in `requires` (#2034).
 *
 * The tab goes to that route before step 1, the same way it goes to a `startPath`, and the same
 * reset applies once it is there. Two differences, both because the flow SAID where it must be:
 *
 * - A route with an entity id (`/cases/:id/notes`) keeps the id of the page the tab is on when that
 *   page matches. The recorded address names one record, and that record can be deleted since: a
 *   replay sent there ran a generic flow on a fixture that no longer existed and answered `unknown`.
 * - When replay cannot put the tab on the route, it says so and nothing runs. Running anyway gave a
 *   verdict about another page, reported as a missing or ambiguous anchor.
 */
async function arriveAtDeclaredRoute(
  sessions: SessionManager,
  session: StartPathSessionWithCommands,
  flow: FlowFile,
  route: string,
  move: MoveOptions,
): Promise<StartPathArrival> {
  const current = currentPathOf(session);
  if (current === undefined) {
    return {
      unreached: unreachedReason(route, undefined, 'replay cannot see which page it is on'),
    };
  }
  const here = onRoute(current, route);
  // The opt-out keeps the tab as it is. It does not make another page the right one.
  if (0 < establishedState(flow).length) {
    if (unmetRouteClaim(flow, current) === undefined) {
      return {};
    }
    return {
      unreached: unreachedReason(
        route,
        current,
        'the flow also declares state that a page load would discard, so replay does not move the tab',
      ),
    };
  }
  const target = routeTarget(flow, route, current, here);
  if (target === undefined) {
    return {
      unreached: unreachedReason(
        route,
        current,
        'the route names an entity id, and the flow records no address on that route to open',
      ),
    };
  }
  const moved = await moveTo(
    sessions,
    session,
    flow,
    target,
    samePath(current, target),
    current,
    move,
  );
  if (moved === undefined) {
    return { unreached: unreachedReason(route, current, `the page refused to open ${target}`) };
  }
  const landed = moved.session === undefined ? current : currentPathOf(moved.session);
  // Every declared route claim, its `contains` too, is checked on the page replay arrived at.
  const unmet =
    landed === undefined ? 'replay cannot see which page it is on' : unmetRouteClaim(flow, landed);
  if (unmet === undefined) {
    return moved;
  }
  const { redirected, ...rest } = moved;
  const why =
    redirected === undefined
      ? `replay opened ${target}, and ${unmet}`
      : `replay opened ${target}, and the app sent the tab to another page`;
  return { ...rest, unreached: unreachedReason(route, landed, why) };
}

/**
 * Where replay sends the tab for a declared route.
 *
 * A pattern that the tab already matches: the tab's own page, so its id is kept. A pattern whose
 * ids the tab can give (another section of the same case): the route with those ids. Else the
 * flow's `startPath` when it is on the route, because it is the page the journey was recorded on.
 * Else the route itself when it is a plain path. A pattern with no address to open has no target.
 */
function routeTarget(
  flow: FlowFile,
  route: string,
  current: string,
  here: boolean,
): string | undefined {
  const pattern = isRoutePattern(route);
  if (here && pattern) {
    // Without its query: `moveTo` keeps the query unless the previous replay left it.
    return current.replace(/\?[^#]*/, '');
  }
  const filled = pattern ? fillRouteParams(route, current) : undefined;
  if (filled !== undefined) {
    return filled;
  }
  const start = flow.startPath;
  if (start !== undefined && 0 < start.length && onRoute(start, route)) {
    return start;
  }
  return pattern ? undefined : route;
}

/** Why a flow with a declared route did not run, and the one move that lets it. */
function unreachedReason(route: string, current: string | undefined, why: string): string {
  const where = current ?? 'a page replay cannot see';
  return (
    `this flow declares that it starts on ${route}, but the tab is on ${where}: ${why}. ` +
    `Nothing ran and nothing was proved. Open a page on ${route} (reticle_navigate), then replay`
  );
}

/**
 * Why step 1 failed after the reset, and the one line that opts the flow out.
 *
 * No tool writes `requires`, so naming the field was advice nobody could act on without guessing its
 * shape. The first anchor IS the precondition: the element step 1 needs, present before it runs.
 */
function resetCostHint(flow: FlowFile, target: string): string {
  const first = flow.steps?.[0];
  const needs = first === undefined ? undefined : anchorPrecondition(first.anchor);
  const optOut =
    needs === undefined
      ? 'Declare what it needs (`requires`) in the flow file to opt out of the reset'
      : `Add \`"requires":${JSON.stringify([needs])}\` to the flow file to opt out of the reset`;
  return (
    `replay reloaded ${target} before step 1 and the first anchor did not come back — this flow ` +
    `starts from state a page load discards. ${optOut}, or record it from a cold page`
  );
}

/**
 * Send a tab somewhere and wait for the session that comes back.
 *
 * A navigation is a full page load: the session that issued it DIES and a successor connects with a
 * new id. Every caller therefore has to wait for that successor rather than reuse the handle it
 * already holds, and getting this wrong does not error — it leaves the caller talking to a session
 * that will never answer again.
 *
 * Extracted so there is ONE of these rather than one per caller. `arriveAtStartPath` decides WHETHER
 * to move and this decides how, which is also why the deliberate short-circuits live up there and
 * not in here: a caller that has already decided it must move should not have to argue with them.
 */
/**
 * How a navigate ended: target, redirect, refusal (untouched tab), or no successor. `wait` is set
 * when the page's loading earned it time past the budget.
 */
export type NavigateOutcome =
  | { kind: 'arrived'; session: Session; wait?: StartPageWait }
  | { kind: 'redirected'; session: Session; wait?: StartPageWait }
  | { kind: 'refused' }
  | {
      kind: 'lost';
      waitedMs: number;
      stillLoading: boolean;
      /** The page did not answer whether it was still loading. */
      unanswered: boolean;
      /** The request that kept the page loading, when the probe named one. */
      openRequest?: string;
      /** The page's renderer crashed. */
      crashed?: true;
      wait?: StartPageWait;
    };

/**
 * Whether assigning `to` from `from` is a jump within the same document. That is the case when the
 * URLs differ at most in the fragment and `to` has a fragment; a browser then loads no page. Without
 * a fragment, the same URL reloads by itself. Undefined or unparsable URLs are not a jump.
 */
export function isFragmentJump(from: string | undefined, to: string): boolean {
  if (from === undefined) {
    return false;
  }
  try {
    const a = new URL(from);
    const b = new URL(to);
    if (0 === b.hash.length) {
      return false;
    }
    a.hash = '';
    b.hash = '';
    return a.href === b.href;
  } catch {
    return false;
  }
}

export async function navigateAndAwait(
  sessions: SessionManager,
  session: {
    id: string;
    /** Optional because a session's URL is, and `carryReticleIdentity` already handles its absence. */
    url?: string;
    command(name: string, args?: Record<string, unknown>): Promise<CommandResult>;
  },
  destination: string,
  expectedPath: string,
  timeoutMs: number,
  clock: ArrivalClock = REAL_ARRIVAL_CLOCK,
  options: {
    /** True when the destination is the page we are already on — see `arrivedSuccessor`. */
    isReload?: boolean;
    /** Whether the navigated page is still loading; absent when it cannot be asked. */
    stillLoading?: LoadingProbe;
    loadingCapMs?: number;
    /**
     * Accept the first NEW page at once, on any path. A flow's `navigate` step opens a URL the
     * server may redirect (a paused short link goes to `/404`), and the page that connects is the
     * destination. Start-page arrival leaves this off: it waits for its own path first.
     */
    acceptRedirect?: boolean;
  } = {},
): Promise<NavigateOutcome> {
  const { isReload = false, stillLoading, acceptRedirect = false } = options;
  const loadingCapMs = options.loadingCapMs ?? START_PATH_LOADING_CAP_MS;
  // A leased tab is addressed by URL params, so navigating without them would strand the lease.
  const url = carryReticleIdentity(session.url, destination);
  try {
    const outcome = await session.command(ReticleCommand.NAVIGATE, { url });
    if (!outcome.ok || true !== asRecord(outcome.result)['ok']) {
      return { kind: 'refused' };
    }
    // A same-document URL with a fragment loads no page: the browser only jumps within it. Ask for
    // the load this function waits for. A hash-routed app's replay never started without it.
    if (isFragmentJump(session.url, url)) {
      await session.command(ReticleCommand.REFRESH, {});
    }
  } catch (error: unknown) {
    // A navigation that unloads the page rejects the very command that asked for it — the transport
    // dies with the document. Reading that as "the navigate failed" skipped the arrival poll below
    // and left replay driving a handle that could never answer again, which is how a flow with a
    // startPath died at step 1 on an app that had loaded perfectly. Anything else is a real refusal.
    if (!isDocumentGoneError(error)) {
      return { kind: 'refused' };
    }
  }
  const start = clock.now();
  const deadline = start + timeoutMs;
  const cap = start + Math.max(timeoutMs, loadingCapMs);
  let loading = false;
  let unanswered = false;
  let extended = false;
  // One question at a time: a page that does not answer is not asked again until it answers, so a
  // frozen page does not collect one pending `page.evaluate` for each poll.
  let asking: Promise<Asked> | undefined;
  const extendedWait = (): { wait?: StartPageWait } =>
    extended
      ? { wait: { waitedMs: clock.now() - start, budgetMs: timeoutMs, stillLoading: loading } }
      : {};
  for (;;) {
    const arrived = arrivedSuccessor(sessions, session.id, expectedPath, session, isReload);
    if (true === arrived?.matches) {
      return { kind: 'arrived', session: arrived.session, ...extendedWait() };
    }
    if (acceptRedirect && arrived !== undefined) {
      return { kind: 'redirected', session: arrived.session, ...extendedWait() };
    }
    if (clock.now() >= deadline) {
      // A live redirect is a different result from no SDK reconnection at all.
      if (arrived !== undefined) {
        return { kind: 'redirected', session: arrived.session, ...extendedWait() };
      }
      // Past the budget, only a page that says it is still loading earns more time (#1705), or one
      // that does not answer: it can be busy running what it loaded (#2155). The cap ends both.
      let said: Asked = { answer: LoadAnswer.LOADED };
      if (stillLoading !== undefined) {
        asking ??= askPage(stillLoading).finally(() => {
          asking = undefined;
        });
        said = await answerWithin(asking, PAGE_ANSWER_MS, NO_ANSWER);
      }
      loading = LoadAnswer.LOADING === said.answer;
      unanswered = LoadAnswer.NO_ANSWER === said.answer;
      extended ||= LoadAnswer.LOADED !== said.answer;
      if (LoadAnswer.LOADED === said.answer || clock.now() >= cap) {
        return {
          kind: 'lost',
          waitedMs: clock.now() - start,
          stillLoading: loading,
          unanswered,
          ...(said.openRequest === undefined ? {} : { openRequest: said.openRequest }),
          ...(true === said.crashed ? { crashed: true } : {}),
          ...extendedWait(),
        };
      }
    }
    await clock.sleep(START_PATH_POLL_MS);
  }
}

// A flow recorded in one language finds no match on a page that shows another: the copy is
// translated and nothing is broken. Without the hint below the drift reads like a lost element.

/**
 * The drifts that copy can cause: a role or text anchor with no match, and a text check that never
 * held. A test id, a store value or a request reads no copy, so a language change is never their cause.
 */
const COPY_DRIFTS: ReadonlySet<DriftReason> = new Set<DriftReason>([
  DriftReason.COMPONENT_NOT_FOUND,
  DriftReason.SIGNAL_NOT_OBSERVED,
]);

/** The page the replay ran on, as far as its language goes. */
export interface PageLanguage {
  lang: string | undefined;
}

/** Whether the first drift is one that copy can cause, so a language change can explain it. */
function hasCopyDrift(result: FlowReplayResult): boolean {
  const drift = result.steps.find((step) => step.drift !== undefined)?.drift;
  return drift !== undefined && COPY_DRIFTS.has(drift.reasonKind);
}

/** The primary language subtag, so `en` and `en-US` are the same language. */
function primaryLanguage(tag: string): string {
  return (tag.split('-')[0] ?? tag).toLowerCase();
}

/**
 * When a copy drift happens on a page whose language is not the recorded one, say so.
 *
 * A drift gets the language change in `decision.whatChanged` and a locale-free anchor first in
 * `decision.nextAction`. A miss on the first step makes the replay `unverifiable`, and its reason
 * gets the same two sentences. The earlier advice stays after them, because a miss can still have
 * another cause.
 *
 * Silent when the flow has no `startLang`, the page sets no language, or the languages agree.
 */
export function applyPageLanguageHint(
  result: FlowReplayResult,
  flow: FlowFile,
  page: PageLanguage,
): void {
  const recorded = flow.startLang;
  const current = page.lang;
  if (
    recorded === undefined ||
    current === undefined ||
    primaryLanguage(recorded) === primaryLanguage(current)
  ) {
    return;
  }
  if (!hasCopyDrift(result)) {
    return;
  }
  const changed = `the page language changed: the flow was recorded on lang "${recorded}" and the page now has lang "${current}"`;
  const advice =
    `The step looks for copy in "${recorded}" and the page shows "${current}". ` +
    'Replay on a page in the recorded language, or anchor this step on something that does not change with the language, such as a test id. ' +
    'If the language is not the cause:';
  if (result.status === ReplayStatus.UNVERIFIABLE && result.unverifiable !== undefined) {
    result.unverifiable.reason = `${changed}. ${advice} ${result.unverifiable.reason}`;
    return;
  }
  const decision = result.decision;
  if (result.status !== ReplayStatus.DRIFT || decision === undefined) {
    return;
  }
  decision.whatChanged =
    decision.whatChanged === undefined ? changed : `${decision.whatChanged} — ${changed}`;
  decision.nextAction = `${advice} ${decision.nextAction}`;
}

/**
 * The page language as the page shows it now: `status.lang` from a status snapshot.
 *
 * The in-page recorder reads `<html lang>` when a recording starts, so replay reads the same place.
 * The last HELLO is not a source: an app can set `lang` after `connect()`. Undefined when the page
 * sets no language or does not answer.
 */
export async function readPageLanguage(
  page: Pick<Session, 'command'>,
): Promise<string | undefined> {
  try {
    const answer = await page.command(ReticleCommand.SNAPSHOT, { mode: SnapshotMode.STATUS });
    const lang = answer.ok ? asRecord(asRecord(answer.result)['status'])['lang'] : undefined;
    return 'string' === typeof lang ? lang : undefined;
  } catch {
    // A page that went away has no language to compare. The replay result stays as it is.
    return undefined;
  }
}

/** Fold a start-page-mismatch hint onto a non-passing replay's decision (the actionable next move). */
export function applyStartPathHint(result: FlowReplayResult, hint: string | undefined): void {
  if (hint === undefined || result.decision === undefined) {
    return;
  }
  result.decision.suggestedFix = hint;
  result.decision.nextAction = hint;
}

/**
 * Fold what replay knows about its start page onto the result: a wrong route, else another language.
 *
 * A wrong page outranks a wrong language: on another route the copy is not the question. Replay
 * reads the page language only when a copy drift happened on a flow that recorded one.
 */
export async function applyArrivalHints(
  result: FlowReplayResult,
  startPathHint: string | undefined,
  flow: FlowFile,
  page: Pick<Session, 'command'>,
): Promise<void> {
  if (startPathHint !== undefined) {
    applyStartPathHint(result, startPathHint);
    return;
  }
  if (flow.startLang === undefined || !hasCopyDrift(result)) {
    return;
  }
  applyPageLanguageHint(result, flow, { lang: await readPageLanguage(page) });
}
