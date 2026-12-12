/**
 * Wait, briefly, for the SDK to reconnect after a navigation — so `confirmed` can mean something.
 *
 * `window.location.assign(url)` destroys the SDK that would report on the new document, so the
 * navigation itself cannot be confirmed from inside the page. But the SDK reconnects TO THE DAEMON,
 * which makes the daemon the only party that can see arrival happen. Before this, it did not look,
 * and told the agent to poll `reticle_sessions` instead — a tool call on every navigation, on the
 * least reliable tool we ship.
 *
 * Bounded and best-effort by construction: a navigation to a page that is not instrumented, or not
 * there at all, must still return promptly with `confirmed:false` rather than hanging. The clock and
 * the sleep are injected so this is testable without waiting on a real one.
 *
 * The bound is the CALLER'S to set. It was a fixed 5s that `reticle_navigate` did not expose, and a
 * Nuxt SPA reattaching under HMR was measured coming back in 30–60s — so every navigation to it
 * answered `confirmed:false` while the app was still on its way, and nothing the agent could pass
 * would make the daemon wait. `assert` / `wait_for` / `act_and_wait` all spend the caller's
 * `timeout_ms` (resolve-within.ts); this is the same budget applied to the same wait.
 */

import type { Session } from '@/portal/session/session.js';
import type { SessionManager } from '@/portal/session/session-manager.js';
import { awaitDocumentSuccessor, claimOf } from '../../../../portal/session/session-successor.js';

import type { NavigateArrival } from './navigate-result.js';

/**
 * The default when the caller gives no `timeout_ms`: long enough for a dev server to serve a page
 * and the SDK to dial back; short enough to not hang. A caller who knows the app is slower says so.
 */
export const ARRIVAL_TIMEOUT_MS = 5_000;
/** How often an arrival wait looks at the session registry. */
export const ARRIVAL_POLL_MS = 100;

/**
 * Compare only origin + pathname.
 *
 * The app is entitled to add or rewrite the query and hash on arrival — a redirect to
 * `?redirect=%2F`, a router normalising a trailing slash, an auth guard appending a reason. Matching
 * the whole URL string would report `confirmed:false` for a navigation that plainly succeeded, which
 * is the same lie in the opposite direction.
 */
export function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '');
  } catch {
    return false;
  }
}

/**
 * Same origin and path, different fragment: the browser changes the URL WITHOUT replacing the
 * document. There is no replacement to wait for on this path, so it must not be treated as a
 * same-page navigation (#1320).
 */
function sameDocumentFragmentChange(a: string, b: string): boolean {
  if (!samePage(a, b)) {
    return false;
  }
  try {
    return new URL(a).hash !== new URL(b).hash;
  } catch {
    return false;
  }
}

/**
 * The navigation target as an absolute URL, resolved against the tab being navigated — the same
 * resolution the browser applies. An agent passes a path (`/orders?id=4`) as often as a full URL,
 * and `samePage` cannot parse a path, so without this a relative navigation could never confirm.
 */
export function absoluteTarget(target: string, base: string): string {
  try {
    return new URL(target, base).href;
  } catch {
    return target;
  }
}

/**
 * Which session an arrival may be attributed to.
 *
 * Arrival means a session is at the target BECAUSE OF THIS NAVIGATION. The scan had no notion of
 * that: it returned the first session whose page matched, whoever it belonged to. A stale row parked
 * on the origin — in the field report, one belonging to a different app that had previously held the
 * same port — therefore answered for a navigation it had nothing to do with, and `reticle_navigate`
 * reported ITS id as the session the caller had arrived at. Targeting was never wrong; the result
 * was (#785).
 *
 * `sessions.all()` is Map insertion order, so the older stale row is scanned FIRST. That made the
 * wrong id the likely answer rather than a coin flip.
 */
export interface ArrivalScope {
  /**
   * The actual Session object that received the navigation command.
   *
   * A full-document navigation can destroy this session and reconnect the new document
   * with the same id or a different id, so successor detection needs the original object.
   */
  navigatedSession: Session;

  /**
   * The URL the session was on before navigation started.
   *
   * This lets us distinguish "the navigation is still in progress" from
   * "the app redirected the newly arrived document somewhere else."
   */
  navigatedFrom: string;

  /**
   * The DOCUMENT the session was on when the navigation was dispatched.
   *
   * A navigation to the page already shown replaces the document without changing the URL, so the
   * old document is still the connected one until the replacement reports (#1320). Only a different
   * document identity proves the replacement; `undefined` on both sides proves nothing and waits.
   */
  navigatedFromDocumentId?: string;

  /**
   * Sessions connected before dispatch cannot prove this navigation arrived. One already on the
   * target was there before it. One elsewhere, such as a lease on the same app, is another tab: it
   * can reach the target during the wait, but it is not the new document of the navigated tab.
   */
  priorIds: ReadonlySet<string>;
}

/**
 * The sessions connected when the navigation is dispatched: the set `ArrivalScope.priorIds` is
 * built from. The navigated tab's new document is not one of them, so none of the others can be
 * the arrival.
 */
export function idsOpenAtDispatch(sessions: SessionManager): ReadonlySet<string> {
  return new Set(sessions.all().map((s) => s.id));
}

/**
 * Whether `current` is a different document from the one the navigation was dispatched on.
 *
 * A new Session object under the same id is not enough: the SDK also reopens its socket in place,
 * and that replaces the Session while the page stays exactly where it was. What a real unload
 * changes is the document id — the one sampled before dispatch (`navigatedFromDocumentId`) against
 * the one the live session is reporting (`currentDocumentId`). Either side not having reported one
 * yet is "cannot tell", which is never reported as a new document.
 */
function documentUnloaded(scope: ArrivalScope, current: Session): boolean {
  const before = scope.navigatedFromDocumentId;
  const after = current.currentDocumentId;
  return before !== undefined && after !== undefined && before !== after;
}

function findArrival(
  sessions: SessionManager,
  target: string,
  scope: ArrivalScope,
  currentSession: Session,
): NavigateArrival | null {
  let arrived: NavigateArrival | null = null;
  // One snapshot for the whole look, so "is the driven session still connected?" and "has a
  // replacement reported?" are answered from the same moment.
  const snapshot = sessions.all();
  const drivenPresent = snapshot.some((s) => s.id === currentSession.id);
  // Navigating to the page already shown replaces its document without moving the URL, so the
  // OLD document is still the connected one at the first looks; its presence there is not
  // arrival until the replacement reports a different document identity (#1320). A fragment-only
  // change keeps the document, so it is an arrival as soon as the URL matches.
  const replacesDocument =
    samePage(scope.navigatedFrom, target) &&
    !sameDocumentFragmentChange(scope.navigatedFrom, target);

  for (const s of snapshot) {
    // The currently tracked document gets priority because it is the strongest
    // evidence of where this navigation went.
    if (s.id === currentSession.id) {
      if (samePage(s.url, target)) {
        if (replacesDocument && s.currentDocumentId === scope.navigatedFromDocumentId) {
          continue;
        }
        return { sessionId: s.id };
      }

      // Intermediate routes are not necessarily redirects. Keep polling so
      // the document has a chance to reach the requested target.
      continue;
    }

    // A different session that was connected at dispatch cannot prove this
    // navigation arrived.
    if (scope.priorIds.has(s.id)) {
      continue;
    }

    // A session that claims another identity (a lease) is another tab, not the new document of
    // the navigated one, even when it reconnects at the target during the wait.
    if (claimOf(s) !== claimOf({ id: scope.navigatedSession.id, url: scope.navigatedFrom })) {
      continue;
    }

    // While the replaced document is still connected, a DIFFERENT session at the target is an
    // unrelated arrival (a second tab, a neighbour app): the replacement this navigation waits
    // for has not reported yet, and letting the newcomer stand in would confirm too early and
    // name the wrong session (#1320).
    if (replacesDocument && drivenPresent) {
      continue;
    }

    if (samePage(s.url, target)) {
      if (null === arrived) {
        arrived = { sessionId: s.id };
      }
    }
  }

  return arrived;
}

export interface ArrivalClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export const REAL_ARRIVAL_CLOCK: ArrivalClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Poll until a session is present at `target`, or the budget runs out. Returns `null` on timeout —
 * never throws, because a failure to confirm is a legitimate answer, not an error.
 */
export async function awaitArrival(
  sessions: SessionManager,
  target: string,
  scope: ArrivalScope,
  timeoutMs: number = ARRIVAL_TIMEOUT_MS,
  clock: ArrivalClock = REAL_ARRIVAL_CLOCK,
): Promise<NavigateArrival | null> {
  const deadline = clock.now() + timeoutMs;

  for (;;) {
    // Keep checking the live session registry for the entire caller-provided
    // budget. This is important because a document can disconnect and reconnect
    // under another id, and the new session may be at the requested target,
    // including on a different origin.
    const found = findArrival(sessions, target, scope, scope.navigatedSession);

    if (found !== null) {
      return found;
    }

    if (clock.now() >= deadline) {
      break;
    }

    await clock.sleep(ARRIVAL_POLL_MS);
  }

  // Only after the navigation wait has expired do we use successor detection.
  // At this point it is no longer being used to decide whether the requested
  // navigation arrived. It only helps explain where the replaced document
  // landed when the target was never observed.
  const current = sessions.get(scope.navigatedSession.id);

  if (current !== undefined) {
    // Sitting on `navigatedFrom` means two different things: a tab that has not moved, or a page
    // that unloaded and came back here (an auth guard bouncing `/checkout` to `/login` while the
    // tab started on `/login`). Only a document that is provably new tells them apart.
    if (
      !samePage(current.url, target) &&
      (!samePage(current.url, scope.navigatedFrom) || documentUnloaded(scope, current))
    ) {
      return {
        sessionId: current.id,
        landedOn: current.url,
      };
    }

    return null;
  }

  const successor = await awaitDocumentSuccessor(sessions, scope.navigatedSession, 0, clock);

  // A successor under another id is only "unique at the origin", which a tab opened by someone else
  // after the driven one went away satisfies equally. On the starting page that guess cannot be told
  // from a redirect, so it is not reported as one.
  if (
    successor !== null &&
    !samePage(successor.url, target) &&
    !samePage(successor.url, scope.navigatedFrom)
  ) {
    return {
      sessionId: successor.id,
      landedOn: successor.url,
    };
  }

  return null;
}
