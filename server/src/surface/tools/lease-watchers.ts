// The tabs a person watches while an agent leases: which one to offer instead of a lease, and how to
// tell them that the agent went somewhere they cannot see.

import { SESSION_HEALTH, originOf } from '@reticlehq/core';
import { watchersToNotify } from '@/portal/session/lease-visibility.js';
import type { ToolDeps } from './tool-kit.js';

/**
 * What to say when a lease was taken while a real tab was already open.
 *
 * Not a refusal. Leases are the highest-value path for autonomous work and an agent that genuinely
 * needs isolation must still get one — but a human watching their own tab cannot see a lease, so
 * when both exist the visible one is the better default and the agent should hear that here, where
 * it is choosing, rather than discover it when somebody asks why nothing is happening.
 */
export const PREFER_EXISTING_NOTE =
  'a non-leased tab for this app was already connected — that is the one a human can see, and this lease is not. Unless you need an isolated context (a second identity, a clean profile, parallel flows), release this lease and drive that sessionId instead.';

/**
 * The first live non-leased session that is THIS app, if any.
 *
 * The watcher selector decides who to NARRATE to, and it is deliberately permissive: an unknown
 * project still gets told, because a dark HUD is worse than a note that did not concern you. That
 * is the right trade for a broadcast and the wrong one here, where a single `[0]` is handed back as
 * "drive this instead". With `projectId` undefined — and it is an OPTIONAL argument that an
 * acquiring agent has no reason to pass — every non-leased session qualified and the answer was
 * whichever the map yielded first: leasing `localhost:4312` recommended a tab on `:5173`, another app.
 *
 * So this narrows by the one thing a lease always knows: the ORIGIN it is being taken against.
 * `projectId` still narrows further when given. Nothing is recommended when nothing matches, which
 * is the honest answer — a lease is simply correct then.
 */
export function liveTabFor(
  deps: ToolDeps,
  projectId: string | undefined,
  url: string,
): string | undefined {
  const pool = deps.pool;
  if (pool === undefined) {
    return undefined;
  }
  const wanted = originOf(url);
  if (wanted === undefined) {
    return undefined;
  }
  try {
    const candidates = deps.sessions
      .all()
      .filter((session) => session.url !== undefined && originOf(session.url) === wanted)
      // Nor a tab gone silent: one last heard from 105s earlier was named here and answered nothing.
      .filter((session) => (session.lastSeenMs?.() ?? 0) <= SESSION_HEALTH.STALE_THRESHOLD_MS)
      .map((session) => ({ id: session.id, projectId: session.projectId }));
    return watchersToNotify(candidates, pool.leasedSessionIds(), projectId)[0];
  } catch {
    return undefined;
  }
}

/**
 * Tell the tabs a human is watching that the agent has gone somewhere they cannot see.
 *
 * Fire-and-forget, and deliberately never able to fail the tool: this is a courtesy to a person, and
 * a lease that succeeded must not be reported as failed because a narration could not be posted to
 * some unrelated tab. `pushNarration` is already fire-and-forget; the try/catch covers a session
 * that disconnects between listing it and posting to it.
 */
export function tellWatchers(
  deps: ToolDeps,
  projectId: string | undefined,
  text: string,
  level: string,
): void {
  const pool = deps.pool;
  if (pool === undefined) {
    return;
  }
  try {
    const candidates = deps.sessions
      .all()
      .map((session) => ({ id: session.id, projectId: session.projectId }));
    for (const id of watchersToNotify(candidates, pool.leasedSessionIds(), projectId)) {
      deps.sessions.get(id)?.pushNarration(text, true, undefined, level);
    }
  } catch {
    // A HUD that missed one line is a smaller problem than a lease reported as broken.
  }
}
