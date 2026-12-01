/**
 * The session that took over after a full-document navigation.
 *
 * Reload keeps the id (sessionStorage). A click that loads a new document often does not: the SDK
 * is torn down with the page and HELLO's back under a new id, while the agent still holds the old
 * one. `navigate` already waits for that HELLO (`awaitArrival`) and returns the new id.
 * `act_and_wait` and `assert` did not, so an MPA drive ended at the first link.
 *
 * Unique at the departed origin (and project, when known). Two live tabs at that origin is still a
 * guess, and a guess here would drive the wrong app.
 */

import { RETICLE_URL_PARAM, originOf } from '@reticlehq/core';
import type { Session } from './session.js';

export interface SessionIdentity {
  id: string;
  url: string;
  projectId?: string;
  /**
   * Where the tab was seen heading just before it went away (#1256). Separate from `url` — the
   * old origin — because successor matching must match on where the tab WAS.
   */
  departedTo?: string;
}

export interface SuccessorClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const POLL_MS = 25;

const REAL_CLOCK: SuccessorClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * The session a URL explicitly CLAIMS to be, via `__reticle_session`.
 *
 * A leased tab carries this marker so the pool can find the context it opened, and an app can set it
 * deliberately so a battery addresses a known id. Either way it is a claim of identity, not a
 * coincidence of origin — which is what makes it the right thing to gate succession on.
 */
export function claimedSessionOf(url: string): string | undefined {
  try {
    return new URL(url).searchParams.get(RETICLE_URL_PARAM.SESSION) ?? undefined;
  } catch {
    return undefined;
  }
}

/** How a leased tab's id begins (`lease-tools.ts` mints them). */
export const LEASE_ID_PREFIX = 'lease-';

/**
 * The identity a departed session claims. A lease claims its own id even when its URL lost the
 * marker: a client-side route change replaces the session URL, and the new URL has none (#2485).
 */
function claimOf(departed: SessionIdentity): string | undefined {
  return (
    claimedSessionOf(departed.url) ??
    (departed.id.startsWith(LEASE_ID_PREFIX) ? departed.id : undefined)
  );
}

/**
 * Whether one session may inherit another's identity.
 *
 * Origin alone is not enough. A leased tab is an isolated context that an AGENT owns and no human
 * can see; the developer's own tab at the same origin is a different trust and visibility domain
 * entirely. Letting one succeed the other meant an expired lease silently redirected the next call
 * into somebody's real browser tab — observed, twice, and reported as success.
 *
 * So a session that claims an explicit identity only ever succeeds to one claiming the SAME
 * identity. A session that claims none is unaffected, which is the ordinary reload case this whole
 * mechanism exists for.
 */
function mayInherit(departed: SessionIdentity, candidate: SessionIdentity): boolean {
  const claimed = claimOf(departed);
  if (claimed === undefined) {
    return true;
  }
  return claimedSessionOf(candidate.url) === claimed;
}

function identityOf(session: Session): SessionIdentity {
  return {
    id: session.id,
    url: session.url,
    ...(session.projectId === undefined ? {} : { projectId: session.projectId }),
  };
}

/**
 * The one live session that can honestly take over from `departed`, or undefined when none or more
 * than one could.
 *
 * A same-id reconnect is a successor: the id survived in sessionStorage, the document did not.
 */
export function pickDocumentSuccessor(
  live: readonly SessionIdentity[],
  departed: SessionIdentity,
): SessionIdentity | undefined {
  const origin = originOf(departed.url);
  if (origin === undefined) {
    return undefined;
  }
  // A candidate must belong to the same app. `sessionStorage` is scoped to the ORIGIN rather than
  // the app, so recycling a port (stop app A on :3000, start app B, reload the tab) has app B read
  // app A's id out of storage and register under it with its own projectId. The guard was on the
  // candidate search only, and a matching id returned before it ran — so an explicit sessionId was
  // answered by a different product, and every observation afterwards was about the wrong app
  // (#785).
  const sameProject = (s: SessionIdentity): boolean =>
    departed.projectId === undefined || s.projectId === departed.projectId;
  const atOrigin = live.filter((s) => originOf(s.url) === origin);
  const sameId = atOrigin.find((s) => s.id === departed.id);
  // `mayInherit` deliberately does NOT apply here. It asks whether ANOTHER session may take over a
  // claimed identity, and a matching id is not another session — it is this one, reconnecting with
  // the id that survived in sessionStorage. The claim lives in a URL PARAM, which an ordinary
  // navigation drops (`navigate { url, reload: true }` reloads the bare address), so demanding it
  // again would refuse the reload this whole mechanism exists for. A leased context has its own
  // sessionStorage, so a human's tab cannot pick the id up that way — only by carrying the param,
  // which satisfies `mayInherit` anyway. The gate would cost the ordinary case and buy nothing.
  //
  // Refusal, not a second guess, when the project does not match: an exact id match belonging to
  // another app is the strongest evidence there is that the caller's id is stale, so falling
  // through to whatever else sits on the origin would be the silent redirect this prevents.
  if (sameId !== undefined) {
    return sameProject(sameId) ? sameId : undefined;
  }
  const others = atOrigin.filter(
    (s) => s.id !== departed.id && sameProject(s) && mayInherit(departed, s),
  );
  if (1 !== others.length) {
    return undefined;
  }
  return others[0];
}

/**
 * Whether `candidate` was already connected before the agent last drove `departed`.
 *
 * Such a tab is a SIBLING, never the document the departed tab's navigation produced: that document
 * can only have connected after the command that caused it. Without this, two tabs of one project
 * were resolved as "unique at the origin" in the gap before the departed tab came back, and a verdict
 * for tab A was graded on tab B (#983, reproduced by driving). Measured as ages rather than instants,
 * so both sides read the same clock at the same moment and the comparison does not drift while a
 * caller polls.
 */
export function openedBeforeDeparture(
  candidate: Pick<Session, 'staleMs'>,
  departed: Pick<Session, 'agentIdleMs'>,
): boolean {
  return candidate.staleMs() > departed.agentIdleMs();
}

export interface SuccessorRegistry {
  get(id: string): Session | undefined;
  all(): readonly Session[];
}

/**
 * Poll until a successor of `departed` is live, or the budget runs out. Null on timeout — never
 * throws, because failing to follow is a legitimate `observation_lost`, not an error.
 */
export async function awaitDocumentSuccessor(
  sessions: SuccessorRegistry,
  departed: Session,
  timeoutMs: number,
  clock: SuccessorClock = REAL_CLOCK,
): Promise<Session | null> {
  const deadline = clock.now() + timeoutMs;
  const departedIdentity = identityOf(departed);
  for (;;) {
    const sameId = sessions.get(departed.id);
    if (sameId !== undefined && sameId !== departed) {
      return sameId;
    }
    // The departed session often still sits in the registry until the socket close lands. Leave it
    // out of the pick, or same-id-first would keep returning the page that just unloaded.
    const picked = pickDocumentSuccessor(
      sessions
        .all()
        .filter((s) => s !== departed && !openedBeforeDeparture(s, departed))
        .map(identityOf),
      departedIdentity,
    );
    if (picked !== undefined) {
      const live = sessions.get(picked.id);
      if (live !== undefined && live !== departed) {
        return live;
      }
    }
    if (clock.now() >= deadline) {
      return null;
    }
    await clock.sleep(POLL_MS);
  }
}
