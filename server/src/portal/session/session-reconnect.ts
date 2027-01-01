/**
 * Block until a reloaded page has re-announced itself under the same session id.
 *
 * A reload tears the SDK down. The id survives (see session-continuity), and the daemon replaces the
 * old Session with a new one when the page says HELLO again — so "is it back?" is exactly "does a
 * DIFFERENT object hold this id now?". Identity, not a flag: the returning page always constructs a
 * new Session, and nothing else can claim an id it already owns.
 *
 * Polls a live getter rather than subscribing, because there is no reconnect event to subscribe to
 * and inventing one for this would be a wire change for a two-second wait.
 */

interface WaitForReconnectOptions {
  /** The session registered under this id right now, or undefined if none is. */
  current: () => object | undefined;
  /** The session object that was live when the reload was dispatched. */
  previous: object;
  /** Give up after this much elapsed time and let the caller report it honestly. */
  timeoutMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pollMs?: number;
}

/**
 * How often to look for the reconnected session.
 *
 * 25ms, not 100. What is being polled is an in-memory map lookup — no I/O, no browser round-trip —
 * while the thing being waited for is an EVENT (the reloaded page's HELLO). At 100ms the agent paid
 * up to a full interval of dead time after the page was already back, on every navigate-with-reload.
 * Measured across the fixture fleet, `reticle_navigate` clustered at 105 / 202-206 / 308 / 407ms —
 * the poll grid, visible in the data. Four times the checks of something this cheap costs nothing
 * anyone can measure.
 */
const DEFAULT_POLL_MS = 25;

/**
 * How long a reload is worth waiting for before answering "not confirmed".
 *
 * A production build is back in well under a second; a cold dev-server route rebuild is the slow
 * case this budget is sized for. It is a CEILING, not a delay — the common path returns on the first
 * or second poll.
 */
export const RELOAD_RECONNECT_TIMEOUT_MS = 5000;

export async function waitForReconnect(opts: WaitForReconnectOptions): Promise<boolean> {
  const poll = opts.pollMs ?? DEFAULT_POLL_MS;
  const start = opts.now();
  for (;;) {
    const live = opts.current();
    if (live !== undefined && live !== opts.previous) return true;
    if (opts.now() - start >= opts.timeoutMs) return false;
    await opts.sleep(poll);
  }
}

/**
 * A leased tab that is only loading a page. Its SDK disconnects while the new page loads and
 * dials in again under the same id, about 1.5 s later on the-internet.herokuapp.com. A tool call
 * that lands in that gap failed with "no connected session … is still open", and the Harness
 * treated it as the end of the drive: two of five long tasks broke this way through Reticle
 * Desktop's engine. `runTool` (surface/tools/invoke-tool.ts) asks this before it gives up. When
 * the tab came back, a tool that only reads is called once more; a tool that acts is NOT, because
 * its action may have run before the page loaded (a side agent's review: a second "Pay"). It
 * answers STEP_MAY_HAVE_RUN, so the drive reads the page before it acts again. Only that refusal
 * waits; an ended lease, or any other error, does not.
 */
/** The answer for a tool that acts when its tab loaded a page during the step. */
export const STEP_MAY_HAVE_RUN =
  'The tab loaded a new page during this step, and it is connected again. The step may have run: read the page before you act again.';

/** The words of the refusal for a lease that is still open while its page has no reader. */
const STILL_OPEN = 'is still open on';
/** The start of that refusal: it names a session that is not connected. */
const NOT_CONNECTED = 'no connected session with id';

/** What the wait reads: the session now, and the clock. */
export interface ReconnectDeps {
  get: (sessionId: string) => object | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/**
 * True when `error` is the refusal for the open lease `sessionId` and its tab connected again
 * within the reload wait. False at once for any other error, or with no session id.
 */
export async function reconnectedAfterLoad(
  error: unknown,
  sessionId: string | undefined,
  deps: ReconnectDeps,
): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error);
  if (
    sessionId === undefined ||
    !message.includes(NOT_CONNECTED) ||
    !message.includes(STILL_OPEN)
  ) {
    return false;
  }
  return waitForReconnect({
    current: () => deps.get(sessionId),
    // Any session under the id is the tab back: none was connected when the call failed.
    previous: {},
    timeoutMs: RELOAD_RECONNECT_TIMEOUT_MS,
    now: deps.now,
    sleep: deps.sleep,
  });
}
