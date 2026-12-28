/**
 * Why a leased tab did not dial in.
 *
 * The lease pool opens the app itself, which is what makes it the highest-value path in the product
 * — it does not wait for the human's tab. A leased session is driven far harder than an unleased
 * one and is where most of the bugs anybody finds are actually found, so a lease that does not
 * dial in costs more than any other kind of failed start.
 *
 * The old hint asked "is <url> running with @reticlehq/core enabled?", which is the one thing that
 * cannot be in doubt: the pool just navigated a real browser to it. Its replacement then swung to
 * the other confident-but-unevidenced claim — "the usual cause is a PORT MISMATCH" — and the daemon
 * ended up contradicting ITSELF inside one response, saying in `reticle_sessions` that a session had
 * connected earlier "so the wiring is correct" and here that the port was probably wrong. In every
 * field report we looked at, the port was correct, and `reticle init`
 * would have been the wrong action every single time.
 *
 * So: rank by what the daemon actually knows, and fall back to the differential only when it knows
 * nothing. A cause we hold positive evidence against is not printed at all.
 */

import { isLoopbackHostname, LeaseNotReadyReason } from '@reticlehq/core';
import type { ConnectModuleFailure } from '@/portal/pool/connect-failure.js';
import { HeldLeaseReload, type LeaseReaderFailure } from './lease-readiness.js';
import { INIT_COMMAND } from '@/portal/session/no-session-next-action.js';

/** What the daemon can say for certain at the moment a lease comes back unconnected. */
export interface LeaseEvidence {
  /** A dial WAS made and turned away, with the reason. The only certain cause there is. */
  refusal?: string;
  /** An app for this project has connected on this port before (durable, survives a restart). */
  previouslyConnected?: boolean;
  /** The project has been through `init` — so recommending it again cannot help. */
  initialized?: boolean;
  /** The framework `.reticle.json` declares, used to rank rather than to decorate. */
  framework?: string;
  /**
   * Whether any Reticle marker was found in the page the lease loaded.
   *
   * The single bit that separates the two commonest cases — "this app ships no SDK" and "the SDK
   * loaded but could not reach the daemon" — which today produce identical messages. Absent means
   * NOT CHECKED, and an absent bit prints nothing: a marker check that could not run must not be
   * reported as a marker that was not found.
   */
  sdkMarker?: boolean;
  /**
   * The page's own Content-Security-Policy, read off the served document, when it refuses the
   * bridge. Proof rather than a guess: the connection cannot happen until the policy allows it.
   */
  cspBlock?: { problem: string; fix: string };
  /**
   * The websocket URL the leased page actually tried, read from its own console.
   *
   * The only per-page proof there is about where the dial WENT. `refusal` proves a dial arrived
   * HERE; this proves where one was aimed, which is the strictly more useful fact when it was aimed
   * somewhere else — the case in which no refusal exists to be recorded, because nothing arrived.
   *
   * Absent means the page said nothing, never that it dialled correctly.
   */
  dialledUrl?: string;
  /**
   * A load or import-time error from the app's Reticle connect module (`/@reticle-connect`,
   * `src/reticle-dev.ts`, or equivalent), recorded before `goto` finished (#1241).
   */
  connectFailure?: ConnectModuleFailure;
}

const NUXT = 'nuxt';

const PORT_DIFFERENTIAL =
  "The usual cause is a PORT MISMATCH: the app's SDK connects to the port it was BUILT with, so a " +
  "daemon on a different port never hears from it — check the app's reticle port (`.reticle.json`, " +
  "RETICLE_PORT, or the build plugin's `port`), or start the daemon on the port the app expects.";

/**
 * The causes that actually occur on a wired app, in the order they occur. Mirrors the no-session
 * diagnosis deliberately: two surfaces answering the same question must not rank it differently.
 */
const REAL_CAUSES =
  'Causes that produce exactly this and are NOT a port problem: (a) the SDK is in the bundle but ' +
  '`connect()` is never reached — a dev-mode guard or a missing runtime-config value returning ' +
  'early, which emits nothing at all; (b) the dev server was started BEFORE the Reticle plugin was ' +
  'added, so it is not in the bundle — restart it, HMR is not enough; (c) a peer dependency is ' +
  'missing (typically `@reticlehq/react` in a non-React app) so the dynamic import fails silently; ' +
  '(d) the page is not on localhost, where the SDK needs BOTH `allowNonLocalhost: true` and a ' +
  'pairing token — the flag alone is not sufficient.';

const NUXT_FIRST =
  'This project is Nuxt: the most likely cause by a distance is a dev server that predates the ' +
  'Reticle plugin, because Nuxt does NOT register a newly added plugin on HMR. Restart `nuxt dev` ' +
  'and re-acquire before investigating anything else.';

/**
 * The last sentence of every not-connected hint. It is true for an MCP caller, which keeps the
 * lease. The CLI releases the lease itself, and puts `LEASE_RELEASED_SENTENCE` in its place.
 */
export const LEASE_KEPT_SENTENCE =
  'The tab stays leased. Release it with reticle_lease{action:"release"}.';
const RELEASE = LEASE_KEPT_SENTENCE;

/** The sentence for a lease that is already released. */
export const LEASE_RELEASED_SENTENCE = 'The lease is released.';

const PRODUCTION_STUB =
  ' If this is a production build (`vite build`, `next build`, `next start`, or a deployed site), it strips ' +
  'Reticle or replaces it with an inert stub by design; point the lease at the dev server instead.';

function isRemoteUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return !isLoopbackHostname(hostname);
  } catch {
    return false;
  }
}

/** The https form of `url` when it is plain http on a host that is not loopback, else undefined. */
function insecureRemoteUrl(url: string): string | undefined {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const target = new URL(url);
  if ('http:' !== target.protocol || isLoopbackHostname(target.hostname.toLowerCase())) {
    return undefined;
  }
  target.protocol = 'https:';
  return target.href;
}

function markerClause(sdkMarker: boolean | undefined): string {
  if (sdkMarker === undefined) {
    return '';
  }
  return sdkMarker
    ? ' A Reticle SDK marker WAS found in the page that loaded, so the app does ship the SDK — the ' +
        'question is only why it did not reach this daemon.'
    : ' No Reticle SDK marker was found in the page that loaded. That is a check of the SERVED ' +
        'document, so a lazily-imported SDK can still be missed — but combined with the rest it ' +
        'points at a bundle that carries no Reticle at all, i.e. wiring that never took effect.';
}

/**
 * The port a websocket URL names, or undefined when it names none we can read.
 *
 * `ws://host/path` with no explicit port is deliberately undefined rather than defaulted to 80: a
 * guessed port compared against the daemon's would manufacture a mismatch out of nothing, and this
 * branch outranks every other cause. No answer is correct here; a plausible one is not.
 */
function dialledPort(url: string | undefined): number | undefined {
  if (url === undefined) {
    return undefined;
  }
  try {
    const port = new URL(url).port;
    return '' === port ? undefined : Number(port);
  } catch {
    return undefined;
  }
}

/**
 * The reason that goes with {@link leaseNotConnectedHint}. It is a refused dial only when the hint
 * names the refusal, so the two cannot disagree: the checks here must match the checks before the
 * refusal branch there.
 */
export function leaseNotConnectedReason(
  url: string,
  port: number,
  evidence: LeaseEvidence = {},
): LeaseNotReadyReason {
  const dialled = dialledPort(evidence.dialledUrl);
  if (
    (dialled !== undefined && dialled !== port) ||
    (evidence.cspBlock !== undefined && evidence.refusal === undefined) ||
    insecureRemoteUrl(url) !== undefined
  ) {
    return LeaseNotReadyReason.SDK_NEVER_DIALLED;
  }
  if (evidence.refusal !== undefined) {
    return LeaseNotReadyReason.SDK_DIAL_REFUSED;
  }
  if (evidence.connectFailure !== undefined) {
    return LeaseNotReadyReason.CONNECT_MODULE_FAILED;
  }
  return LeaseNotReadyReason.SDK_NEVER_DIALLED;
}

export function leaseNotConnectedHint(
  url: string,
  port: number,
  evidence: LeaseEvidence = {},
): string {
  const opening = `the leased tab loaded ${url} but never dialled this daemon (port ${String(port)}).`;
  const marker = markerClause(evidence.sdkMarker);

  // 0. The page told us where it dialled, and it was not here. Proof, and it outranks the refusal
  //    branch below: a refusal proves a dial reached THIS daemon, which is a fact about some page;
  //    this is a fact about the page in hand. When they disagree, the specific one wins.
  //
  //    Neither side can reach this conclusion alone, which is why it went unsaid for so long. The
  //    page's own warning deliberately refuses to diagnose the daemon — from inside a browser a
  //    daemon that is absent and one that is unreachable are the same observation. The daemon cannot
  //    see a dial that never arrived. Put the address the page names beside the port the daemon is
  //    bound to and the ambiguity disappears.
  const dialled = dialledPort(evidence.dialledUrl);
  if (dialled !== undefined && dialled !== port) {
    return (
      `${opening} The page dialled ${String(evidence.dialledUrl)} (port ${String(dialled)}) and ` +
      `this daemon is on ${String(port)}, so the dial never reached it. Nothing about the app's ` +
      `wiring is in question. Either start the daemon on ${String(dialled)}, or point the app at ` +
      `${String(port)} — the app's port comes from its build config (\`.reticle.json\`, ` +
      `RETICLE_PORT, or the build plugin's \`port\`), and \`reticle.connect({ url })\` ` +
      `overrides it outright.${marker} ${RELEASE}`
    );
  }

  // 0b. The page's own policy forbids the connection. Read off the document it served, so it is
  //     proof about the page in hand, and it holds whether or not the app ships an SDK: neither
  //     `init` nor the zero-install reader can dial out of a page that forbids it. Every cause
  //     below presupposes a page that is allowed to connect, which is why this comes first. A
  //     recorded refusal is the exception: that dial arrived, so the policy did not stop it (#1532).
  if (evidence.cspBlock !== undefined && evidence.refusal === undefined) {
    return (
      `${opening} This page's Content-Security-Policy blocks the connection: ` +
      `${evidence.cspBlock.problem}. That is true whether or not the app has Reticle installed, ` +
      `so installing it will not help until the policy allows the bridge. For development, ` +
      `${evidence.cspBlock.fix}. ${RELEASE}`
    );
  }

  // 0c. A plain-http page on another host. Chrome blocks a page that is not a secure context from
  //     dialling loopback, and the Local Network Access grant does not apply to it. Seen on a
  //     held-out task: the reader was on the page, and the hint said to run init.
  const insecure = insecureRemoteUrl(url);
  if (insecure !== undefined) {
    return (
      `${opening} The page is plain http on a host that is not this machine, so it is not a ` +
      'secure context, and the browser blocks it from connecting to this machine. No install ' +
      `changes that. Acquire ${insecure} if the site serves https, or a copy of the app on ` +
      `localhost. ${RELEASE}`
    );
  }

  // 1. A recorded refusal. The only cause with proof behind it, so nothing outranks it.
  if (evidence.refusal !== undefined) {
    return `the leased tab loaded ${url}. A dial DID arrive and was refused: ${evidence.refusal}${marker} ${RELEASE}`;
  }

  // 1b. The app's Reticle connect module failed to load or threw during import (#1241). Proof
  //     about the page in hand, so it outranks inferred causes and `reticle init`.
  if (evidence.connectFailure !== undefined) {
    return (
      `${opening} The app's Reticle connect module failed to load ` +
      `(${evidence.connectFailure.url}): ${evidence.connectFailure.detail}. ` +
      `Fix that module and reload or acquire again. ${RELEASE}`
    );
  }

  // 2. Nuxt, whose most likely cause differs from every other framework's and which `init` warns
  //    about at install time — while this hint never mentioned it.
  const nuxt = evidence.framework?.toLowerCase() === NUXT ? ` ${NUXT_FIRST}` : '';

  // 3. Proven PORT. Blaming the port here is the self-contradiction this rewrite exists to end —
  //    but "the wiring is correct" was a second claim, and it was not proven at all.
  //
  //    `previouslyConnected` is scoped to project + port, never to the app. In a monorepo, or for
  //    anyone adding a second app, the thing that connected yesterday is a DIFFERENT app. Measured:
  //    an uninstrumented app driven in exactly that situation was told its wiring was correct, and
  //    handed four causes — a dev-mode guard, a stale dev server, a missing peer dependency, a
  //    non-localhost page — every one of which presupposes the SDK is already installed. It was
  //    not. That is the commonest failure there is, and `reticle init` appeared nowhere in the
  //    answer, because the only branch that mentions it is the one reached when nothing is known.
  if (true === evidence.previouslyConnected) {
    const notThisApp =
      true === evidence.sdkMarker
        ? ''
        : ' That may have been a DIFFERENT app, though: this one may carry no Reticle SDK at all, ' +
          `in which case ask the user, then run \`${INIT_COMMAND}\` in ITS directory — every cause below assumes the ` +
          'SDK is already installed.';
    // Never beside a marker that WAS found: "it ships the SDK" and "the build stripped it" cannot
    // both be the story.
    const production =
      true !== evidence.sdkMarker && (false === evidence.sdkMarker || isRemoteUrl(url))
        ? PRODUCTION_STUB
        : '';
    return (
      `${opening} An app for this project HAS connected on this port before, so the port is ` +
      `proven.${notThisApp}${nuxt}${marker}${production} ${REAL_CAUSES} ${RELEASE}`
    );
  }

  // 4. Wired, but never seen connect. Rank the real causes; keep the port differential last, where
  //    the evidence for it actually sits.
  if (true === evidence.initialized) {
    const production = false === evidence.sdkMarker ? PRODUCTION_STUB : '';
    return `${opening}${nuxt}${marker}${production} ${REAL_CAUSES} If none of those, it may be dialling a different daemon than this one: check the app's reticle port matches ${String(port)}. ${RELEASE}`;
  }

  // 5. Nothing known. The differential, plus the possibility this app carries no SDK at all —
  //    except when the marker check already ruled that out, which is the whole reason for the bit.
  // Nothing says the project was ever wired, so `reticle init` stays the advice whenever the SDK
  // was not seen; a production build is the other way to serve a page without it.
  const noSdk =
    true === evidence.sdkMarker
      ? ''
      : ` If the app carries no Reticle SDK at all, ask the user, then run \`${INIT_COMMAND}\` in it.` +
        (false === evidence.sdkMarker || isRemoteUrl(url) ? PRODUCTION_STUB : '');
  return `${opening}${nuxt}${marker} ${PORT_DIFFERENTIAL}${noSdk} ${REAL_CAUSES} ${RELEASE}`;
}

/**
 * The leased page was still loading when the wait ran out, so nothing has failed yet: a slow first
 * dev compile (Angular, a cold Vite) holds the document and its SDK dials in once it finishes.
 * Saying "never dialled" here sent agents off debugging an install that works (#1555).
 */
export function leaseStillLoadingHint(url: string, waitedMs: number): string {
  const seconds = Math.round(waitedMs / 1000);
  return (
    `${url} was still loading after ${seconds}s. Its SDK did not have time to connect. ` +
    'Check reticle_session { action: "list" } again soon, or release and acquire again after the dev server compiles.'
  );
}

/** The hint for a lease whose zero-install reader did not run (#1701). The lease is already released. */
export function leaseReaderFailedHint(url: string, failure: LeaseReaderFailure): string {
  return failure.reason === LeaseNotReadyReason.NOT_HTML_DOCUMENT
    ? `${url} is not an HTML page, so no SDK can connect to it. ${LEASE_RELEASED_SENTENCE} ` +
        'Acquire an HTML page of the app instead.'
    : `The zero-install reader failed on ${url}: ${failure.cause}. ${LEASE_RELEASED_SENTENCE} ` +
        'If the tab closed during setup, acquire again.';
}

/**
 * The hint for a ready lease whose app connect module failed to load (#1241). Without this, a
 * lease that falls back to the zero-install reader returns `ready: true` and hides the broken
 * connect module until a later call fails.
 */
export function leaseConnectModuleFailedHint(
  failure: ConnectModuleFailure,
  zeroInstall: boolean,
): string {
  const fallback = zeroInstall
    ? ' The lease fell back to the zero-install reader, so app-specific Reticle capabilities are missing.'
    : '';
  return (
    `The app's Reticle connect module failed to load (${failure.url}): ${failure.detail}.` +
    `${fallback} Fix that module and reload or acquire again.`
  );
}

/** What `reticle_lease` answers for a held lease that it loaded again and that did not connect. */
export interface KeptLeaseAnswer {
  sessionId: string;
  url: string;
  ready: false;
  notReadyReason: LeaseNotReadyReason;
  reused: true;
  expiresInMs: number;
  leased: number;
  queued: number;
  hint: string;
}

/**
 * The answer for a held lease that is kept although its page did not connect (#1924). The tab is
 * kept, because its context holds the cookies: a new context starts signed out. `reload` says
 * whether its page loaded again; `cause` is why it did not connect, or why it did not load.
 */
export function keptLeaseAnswer(
  lease: {
    sessionId: string;
    origin: string;
    url: string;
    reload: HeldLeaseReload;
    notReadyReason?: LeaseNotReadyReason;
  },
  pool: { leaseTtlMs(sessionId?: string): number; activeCount(): number; queuedCount(): number },
  cause: string,
): KeptLeaseAnswer {
  const reloaded = lease.reload === HeldLeaseReload.RELOADED;
  const what = reloaded
    ? 'Acquire loaded its page again, but the page did not connect.'
    : `Acquire could not load ${lease.url} in it again: ${cause}`;
  return {
    sessionId: lease.sessionId,
    url: lease.url,
    ready: false,
    notReadyReason: lease.notReadyReason ?? LeaseNotReadyReason.SDK_NEVER_DIALLED,
    reused: true,
    expiresInMs: pool.leaseTtlMs(lease.sessionId),
    leased: pool.activeCount(),
    queued: pool.queuedCount(),
    hint:
      `You already hold a lease on ${lease.origin}: ${lease.sessionId}. ${what} The tab and its ` +
      'context are kept, so its cookies and sign-in are kept. A new context has no cookies: ' +
      'release this lease first only if you want one, and pass seedStorage to start it signed in.' +
      (reloaded ? ` ${cause}` : ' Acquire again when the app answers.'),
  };
}

/**
 * Why a held lease's page did not load again, said from what the daemon can check: whether
 * anything accepts a connection on the page's port. Only asked of a loopback URL, where the probe
 * reaches the same server the browser does.
 */
export async function notLoadedCause(
  url: string,
  portAccepts: ((port: number) => Promise<boolean>) | undefined,
): Promise<string> {
  const target = URL.canParse(url) ? new URL(url) : undefined;
  if (portAccepts === undefined || target === undefined || !isLoopbackHostname(target.hostname)) {
    return 'the page did not load. The app may be restarting.';
  }
  const defaultPort = 'https:' === target.protocol ? '443' : '80';
  const port = '' === target.port ? defaultPort : target.port;
  return (await portAccepts(Number(port)).catch(() => false))
    ? `the server on port ${port} accepted the connection, but the page did not finish loading. It may still be compiling.`
    : `nothing accepts connections on port ${port}. The app may be restarting.`;
}
