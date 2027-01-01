/**
 * The honest envelope for a navigation nobody can confirm.
 *
 * `window.location.assign(url)` returns before the page moves, and the SDK that would report on the
 * new document is destroyed by the navigation itself. So a successful NAVIGATE means the browser
 * accepted the instruction — not that anything arrived. Driven against a dead URL it returned
 * `{"ok":true}` while the session died, which is the worst combination available: the agent believes
 * it navigated, is looking at nothing, and has lost Reticle.
 *
 * `reticle_act` already draws this line — `dispatched` (sent) versus `settled` (a frame flushed).
 * This gives navigate the same honesty without changing what it does.
 */
import { NAVIGATION_REDIRECT_NOTE, withoutReticleMarks } from '@reticlehq/core';

/** The session the SDK reconnected as after the page moved, when one was observed in the window. */
export interface NavigateArrival {
  sessionId: string;
  landedOn?: string;
}

export function navigateResult(
  result: {
    ok?: unknown;
    url?: unknown;
    reason?: unknown;
  },
  /**
   * Arrival, if the daemon saw the SDK come back. `null` keeps the original honest envelope.
   *
   * Measured on three fixtures: `confirmed` was `false` on every navigation on every app, because
   * nothing ever set it. A boolean that never varies teaches an agent nothing, and an agent that
   * learns to ignore it will keep ignoring it when it starts meaning something. The daemon is the
   * one place that CAN answer this — the SDK reconnects to it — so making it answer removes a
   * `reticle_sessions` poll from every single navigation.
   */
  arrival: NavigateArrival | null,
  /**
   * The budget the daemon spent waiting for arrival, in ms. Reported on `confirmed:false` so the
   * agent can tell "Reticle stopped waiting" from "the page never came back": the first is fixed by
   * asking for a longer `timeout_ms`, the second is not. Without it the two read identically, and a
   * slow SPA (30–60s to reattach under HMR) looked like a failed navigation on every call.
   */
  waitedMs: number,
): Record<string, unknown> {
  const ok = true === result.ok;
  const reportedUrl = 'string' === typeof result.url ? withoutReticleMarks(result.url) : undefined;
  const base: Record<string, unknown> = {
    ok,
    ...(reportedUrl !== undefined ? { url: reportedUrl } : {}),
    ...('string' === typeof result.reason ? { reason: result.reason } : {}),
  };
  // A refusal is conclusive: the page never moved, so there is nothing unconfirmed to report.
  if (!ok) {
    return base;
  }
  if (arrival !== null) {
    const landedOn =
      'string' === typeof arrival.landedOn ? withoutReticleMarks(arrival.landedOn) : undefined;
    const redirected = landedOn !== undefined;

    return {
      ...base,
      confirmed: !redirected,
      sessionId: arrival.sessionId,
      ...(redirected
        ? {
            landedOn,
            note: `${NAVIGATION_REDIRECT_NOTE} Landed on: ${landedOn}`,
          }
        : {}),
    };
  }
  return {
    ...base,
    confirmed: false,
    waitedMs,
    note:
      'ok means the navigation was DISPATCHED, not that the page arrived. The SDK is torn down by ' +
      'the navigation itself, so nothing here can see the new document, and no session reconnected ' +
      `at the new URL within ${waitedMs}ms. A slow app may still be on its way (an SPA reattaching ` +
      'under HMR can take 30-60s): navigate again with a larger timeout_ms, or call reticle_sessions ' +
      'to confirm a session reconnected before acting; if none appears, the page did not load or is ' +
      'not instrumented.',
  };
}
