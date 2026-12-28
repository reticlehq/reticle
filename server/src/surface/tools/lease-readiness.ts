/**
 * Is a leased tab usable right now? The checks `reticle_lease` runs before it may say `ready: true`.
 * Presence in the sessions map is not enough: the tab has to answer, and it has to be visible.
 * The wait for the tab to connect is here too, with the zero-install reader for a page that stays silent,
 * and the move that takes a reused lease to the page it was asked for.
 */

import { LeaseNotReadyReason, ReticleCommand, RETICLE_URL_PARAM } from '@reticlehq/core';
import { NotHtmlDocumentError } from '@/portal/pool/zero-install.js';
import { waitForReconnect } from '@/portal/session/session-reconnect.js';

/**
 * How long a liveness probe waits for the tab to say anything at all.
 *
 * Short on purpose. This is not "finish the work", it is "are you there" — a page executing
 * JavaScript answers a no-argument command in single-digit milliseconds, and a wedged one is not
 * going to answer in two seconds either.
 */
const LEASE_PROBE_TIMEOUT_MS = 1_500;

/** The narrow slice of a session the probe needs. Anything that quacks like this works. */
interface ProbeableSession {
  command?: (name: string, args: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
}

/**
 * Did the SDK report its tab hidden? A hidden tab answers commands while its timers and rAF are
 * throttled, so a lease on it is `ready` by every other test and verifies nothing (#1351).
 *
 * Known gap: this reads the last PAGE_HEALTH, which lands just after HELLO — a check in that gap sees the
 * default `false`. The pool foregrounding the page is what covers the gap; this catches the rest.
 */
export function tabHidden(session: unknown): boolean {
  return (
    null !== session &&
    'object' === typeof session &&
    true === (session as { info?: () => { hidden?: unknown } }).info?.().hidden
  );
}

/**
 * Why a lease that connected is not ready: `failed` when it did not answer, `tab_hidden` when it
 * answers from a hidden tab, nothing when it is ready.
 */
export function notReadyReason(
  answered: boolean,
  session: unknown,
  failed: LeaseNotReadyReason = LeaseNotReadyReason.SDK_STOPPED_ANSWERING,
): LeaseNotReadyReason | undefined {
  if (!answered) {
    return failed;
  }
  return tabHidden(session) ? LeaseNotReadyReason.TAB_HIDDEN : undefined;
}

/**
 * Does this tab still answer?
 *
 * PRESENCE IS NOT LIVENESS. The sessions map still holds a tab that is attached, streaming events,
 * and answering nothing, so `ready` read off a row in that map hands back a lease that `snapshot`,
 * `state` and `console` then reject (#692). It has to mean the tab replied.
 *
 * ANY reply counts, including one that reports the command failed. The question is whether the SDK
 * answers at all, not what it says — so an SDK too old to know the command replies
 * `unknown command '…'`, and that is proof. Only the absence of a reply is evidence of absence:
 * `PendingCommands.track` REJECTS on timeout and on a dropped socket, and resolves on every real
 * answer, so the two cases are already separated for us.
 *
 * `CAPABILITIES` is the probe because it takes no arguments and returns a small fixed list. No new
 * wire command is introduced: this rides an existing round trip.
 *
 * Fails OPEN. A registry entry with no `command` is a shape this code did not put there, and
 * turning a lease that works into a refusal over a probe that could not run would be a worse
 * failure than the one being fixed.
 */
export async function probeLeaseAlive(
  session: ProbeableSession | undefined,
  timeoutMs: number = LEASE_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const send = session?.command;
  if (send === undefined) {
    return true;
  }
  try {
    await send.call(session, ReticleCommand.CAPABILITIES, {}, timeoutMs);
    return true;
  } catch {
    return false;
  }
}

const LEASE_READY_ATTEMPTS = 100;
const LEASE_READY_POLL_MS = 100;
/** Extra readiness waits allowed while the leased page is still loading (each one is ~10 s). */
const LEASE_LOADING_GRACE_ROUNDS = 3;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One connect wait: how long a tab gets to dial in before the zero-install reader goes in. */
const LEASE_CONNECT_WAIT_MS = LEASE_READY_ATTEMPTS * LEASE_READY_POLL_MS;

/**
 * The longest `reticle_lease { action: "acquire" }` waits for its tab to be ready, when the caller
 * gives no `timeout_ms`. It is the longest wait before this bound existed: the connect wait, the
 * wait after the reader, and the loading grace rounds. So no acquire that was ready before is now
 * refused.
 */
export const LEASE_READY_TIMEOUT_MS = LEASE_CONNECT_WAIT_MS * (2 + LEASE_LOADING_GRACE_ROUNDS);

/** `waitForReconnect` waits for `current` to differ from `previous`: these two always differ. */
const NOT_REGISTERED = {};
const REGISTERED = {};

/**
 * A connect wait for `connectOrInject` that ends at the deadline. Each wait is one connect wait at
 * most, so the reader still goes in at the same time. A wait that starts after the deadline looks
 * once and does not sleep.
 */
export function connectWaitUntil(
  deadline: number,
  now: () => number,
  sleeper: (ms: number) => Promise<void> = sleep,
): (isConnected: () => boolean) => Promise<boolean> {
  return (isConnected) =>
    waitForReconnect({
      current: () => (isConnected() ? REGISTERED : undefined),
      previous: NOT_REGISTERED,
      timeoutMs: Math.min(LEASE_CONNECT_WAIT_MS, Math.max(0, deadline - now())),
      now,
      sleep: sleeper,
      pollMs: LEASE_READY_POLL_MS,
    });
}

/**
 * Wait until the leased tab is registered, answers a probe and is visible, or the deadline passes.
 *
 * A row in the sessions map is not proof that the next call works (#1650): the tab can be attached
 * and answer nothing. So `ready` waits for a reply. Returns the reason at the deadline, or
 * `undefined` when the tab is ready. It always looks once, also when the deadline has passed.
 */
export async function awaitLeaseAnswering(
  registered: () => ProbeableSession | undefined,
  deadline: number,
  now: () => number,
  sleeper: (ms: number) => Promise<void> = sleep,
): Promise<LeaseNotReadyReason | undefined> {
  for (;;) {
    const session = registered();
    const reason =
      session === undefined
        ? LeaseNotReadyReason.SDK_STOPPED_ANSWERING
        : notReadyReason(await probeLeaseAlive(session), session);
    if (reason === undefined || now() >= deadline) {
      return reason;
    }
    await sleeper(LEASE_READY_POLL_MS);
  }
}

/**
 * Poll until the leased tab's SDK has actually registered on the bridge, so the sessionId we return
 * is immediately usable (the page navigates first, then connects a moment later — without this wait
 * an agent's very next call could race and hit "no connected session"). Returns whether it connected
 * in time. `isConnected`, `sleeper`, and `attempts` are injected so this is fast to unit-test.
 */
export async function waitForLeasedSession(
  isConnected: () => boolean,
  sleeper: (ms: number) => Promise<void> = sleep,
  attempts: number = LEASE_READY_ATTEMPTS,
  pollMs: number = LEASE_READY_POLL_MS,
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (isConnected()) {
      return true;
    }
    await sleeper(pollMs);
  }
  return isConnected();
}

/**
 * True when no app SDK on `url` can connect, so a wait for one can only run out (#2148).
 *
 * The daemon refuses an app's own SDK from a public origin that it does not allow, so on such a site
 * the reader can go in at once. A production-mode lease is excluded: its site carries an SDK that
 * the activation ticket admits. A URL that does not parse keeps the wait.
 */
export function appSdkCannotDial(
  url: string,
  appOriginMayDial: (origin: string) => boolean,
  productionMode: boolean,
): boolean {
  if (productionMode) {
    return false;
  }
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  return !appOriginMayDial(origin);
}

/**
 * Wait for the leased tab to connect; if its app never does, hand it the zero-install reader.
 *
 * The decision is taken HERE, by the daemon, on the one fact that settles it: no HELLO arrived. A
 * timer inside the page cannot know that — an app can connect from a dynamic import that resolves
 * after `load` — and a reader injected into a page whose app was about to connect would take its
 * place and drop the app's own options. So an app that connected itself is never touched, and a page
 * that stayed silent through the whole readiness wait is the one that gets a reader.
 */
export async function connectOrInject(
  lease: {
    injectReader?: () => Promise<boolean>;
    isLoading?: () => Promise<boolean>;
    release?: () => Promise<void>;
  },
  isConnected: () => boolean,
  wait: (isConnected: () => boolean) => Promise<boolean> = waitForLeasedSession,
  graceRounds: number = LEASE_LOADING_GRACE_ROUNDS,
  /** True when no app SDK on this page can connect (see appSdkCannotDial): skip the first wait. */
  appCannotDial = false,
): Promise<{
  ready: boolean;
  zeroInstall: boolean;
  stillLoading?: true;
  readerFailure?: LeaseReaderFailure;
}> {
  if (!appCannotDial && (await wait(isConnected))) {
    return { ready: true, zeroInstall: false };
  }
  let injected: boolean;
  try {
    injected = true === (await lease.injectReader?.());
  } catch (err) {
    // No SDK can connect to this tab now (#1701). Release the lease, so that its slot is free.
    await lease.release?.().catch(() => undefined);
    return { ready: false, zeroInstall: false, readerFailure: readerFailureOf(err) };
  }
  if (injected && (await wait(isConnected))) {
    return { ready: true, zeroInstall: true };
  }
  // A slow first dev compile can hold the document past both waits, and its app connects a moment
  // later (#1555). Keep waiting while the page itself says it is still loading, bounded so a page
  // that never finishes cannot hold the acquire forever.
  for (let round = 0; round < graceRounds; round++) {
    if (!(await pageStillLoading(lease))) {
      break;
    }
    if (await wait(isConnected)) {
      return { ready: true, zeroInstall: injected };
    }
  }
  // Re-check right before answering: a connect that landed during the last loading probe counts.
  if (isConnected()) {
    return { ready: true, zeroInstall: injected };
  }
  return (await pageStillLoading(lease))
    ? { ready: false, zeroInstall: false, stillLoading: true }
    : { ready: false, zeroInstall: false };
}

/** Whether the leased page reports it has not finished loading. Unknown counts as loaded. */
async function pageStillLoading(lease: { isLoading?: () => Promise<boolean> }): Promise<boolean> {
  try {
    return true === (await lease.isLoading?.());
  } catch {
    return false;
  }
}

/** Why the zero-install reader did not run, and the short cause that the hint shows. */
export interface LeaseReaderFailure {
  reason: LeaseNotReadyReason;
  cause: string;
}

/** The longest cause that a reader failure keeps. A Playwright error can carry a long call log. */
const READER_CAUSE_MAX_CHARS = 200;

function readerFailureOf(err: unknown): LeaseReaderFailure {
  const message = err instanceof Error ? err.message : String(err);
  // Only the first line: the lines after it are the Playwright call log, not the cause.
  const cause = (message.split('\n')[0] ?? '').slice(0, READER_CAUSE_MAX_CHARS);
  return {
    reason:
      err instanceof NotHtmlDocumentError
        ? LeaseNotReadyReason.NOT_HTML_DOCUMENT
        : LeaseNotReadyReason.READER_FAILED,
    cause,
  };
}

/** How long a moved lease's SDK gets to come back on the new page: the mint path's wait. */
const REUSED_ARRIVAL_MS = LEASE_READY_ATTEMPTS * LEASE_READY_POLL_MS;

/** A URL as a page: without Reticle's own params or the fragment. Undefined when it is not a URL. */
function pageOf(url: string | undefined): string | undefined {
  if (url === undefined) {
    return undefined;
  }
  try {
    const u = new URL(url);
    for (const param of Object.values(RETICLE_URL_PARAM)) {
      u.searchParams.delete(param);
    }
    u.hash = '';
    return u.href;
  } catch {
    return undefined;
  }
}

/**
 * Move a reused lease to the page it was asked for (#1667).
 *
 * Reuse hands back the tab wherever the last caller left it. Answering with the requested url
 * while the tab stayed elsewhere sent the next read to another page. So the tab goes there, and
 * the answer waits for its SDK to come back on that page, as a minted lease's does.
 *
 * `undefined` when there is nothing to move: the tab is already there, or its url is unknown.
 * Otherwise `navigated` says whether the tab got there, `url` is the page it is on, and `arrived`
 * whether its SDK connected there within the wait.
 */
export async function moveReusedLease(
  tabUrl: () => string | undefined,
  requested: string,
  goto: () => Promise<boolean>,
  now: () => number,
): Promise<{ navigated: boolean; url: string; arrived: boolean } | undefined> {
  const from = tabUrl();
  const target = pageOf(requested);
  if (pageOf(from) === undefined || target === undefined || pageOf(from) === target) {
    return undefined;
  }
  const went = await Promise.resolve()
    .then(goto)
    .catch(() => false);
  if (!went) {
    return { navigated: false, url: from ?? requested, arrived: true };
  }
  const start = now();
  while (pageOf(tabUrl()) !== target && now() - start < REUSED_ARRIVAL_MS) {
    await sleep(LEASE_READY_POLL_MS);
  }
  return { navigated: true, url: requested, arrived: pageOf(tabUrl()) === target };
}

/** What loading a held lease's tab again found. */
export const HeldLeaseReload = {
  /** Its tab had already registered, so nothing was loaded again. */
  REGISTERED: 'registered',
  /** The page loaded again. Its SDK may or may not have dialled in since. */
  RELOADED: 'reloaded',
  /** The page is still open, but it did not load: the server did not answer, or it timed out. */
  NOT_LOADED: 'not-loaded',
  /** The page is closed, or its context is gone. Nothing is left to keep. */
  GONE: 'gone',
} as const;
export type HeldLeaseReload = (typeof HeldLeaseReload)[keyof typeof HeldLeaseReload];

/**
 * Load a held lease's tab again in its own context, and wait for its SDK to dial in (#1924).
 *
 * A held lease whose tab never registered used to be released, and a new context minted. That
 * context has no cookies, so a tab the agent had signed in to was closed and replaced by a
 * signed-out one, and the retry could not get the sign-in back. The context is the sign-in, so the
 * retry keeps it and only loads the page again. The reader the first acquire injected is an init
 * script of that page, so it runs again on the new document by itself.
 *
 * A navigation that fails is not a closed tab: a dev server that restarts refuses the connection
 * for a moment, and the context with its cookies is still there. `isOpen` asks the page something,
 * which tells the two apart. A tab that has registered already is left alone.
 */
export async function reconnectHeldLease(
  goto: (timeoutMs: number) => Promise<boolean>,
  isOpen: () => Promise<boolean>,
  isLoading: () => Promise<boolean>,
  isRegistered: () => boolean,
  deadline: number,
  now: () => number,
): Promise<HeldLeaseReload> {
  if (isRegistered()) {
    return HeldLeaseReload.REGISTERED;
  }
  // Bounded by the acquire's own deadline. Playwright reads a timeout of 0 as "none", so at least
  // 1 ms; and raced too, because a frozen page can hold the navigation past its own timeout.
  const budget = Math.max(1, deadline - now());
  const went = await answerWithin(
    Promise.resolve(budget).then(goto),
    budget + PAGE_ANSWER_MS,
    false,
  );
  if (!went) {
    return (await pageStillOpen(isOpen)) ? HeldLeaseReload.NOT_LOADED : HeldLeaseReload.GONE;
  }
  const loading = (): Promise<boolean> => answerWithin(isLoading(), PAGE_ANSWER_MS, false);
  await connectOrInject({ isLoading: loading }, isRegistered, connectWaitUntil(deadline, now));
  return HeldLeaseReload.RELOADED;
}

/**
 * How long one question to a page may take. A page that answers does so in milliseconds; a frozen
 * one (a script in an endless loop) never does, and must not hold the acquire, or a replay, with it.
 */
export const PAGE_ANSWER_MS = 250;

/** `work`'s answer, or `fallback` when it rejects or has not answered within `ms`. */
export async function answerWithin<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
  });
  try {
    return await Promise.race([work.catch(() => fallback), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** How many times a page whose navigation failed is asked whether it is still there. */
const OPEN_PROBE_ATTEMPTS = 3;

/**
 * Whether a page still answers, after a navigation on it failed.
 *
 * Asked more than once, because the first question right after a failed navigation is often lost
 * ("Execution context was destroyed") on a page that is still open, and the next one is answered.
 * A closed page, or a page whose context is closed, refuses every time. A frozen page never answers,
 * so each question is bounded, and it reads as gone.
 */
async function pageStillOpen(isOpen: () => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < OPEN_PROBE_ATTEMPTS; attempt++) {
    const asked = Promise.resolve().then(isOpen);
    if (await answerWithin(asked, PAGE_ANSWER_MS, false)) {
      return true;
    }
    await sleep(LEASE_READY_POLL_MS);
  }
  return false;
}
