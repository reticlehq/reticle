/**
 * Turning "no browser session connected" from a dead end into a next action.
 *
 * The daemon can tell these cases apart, and each has a different, concrete fix:
 *
 *   - a session was here and went away    -> the tab closed or reloaded; reopen it
 *   - something is listening, never dialled, project not wired -> run `reticle init` in THAT app
 *   - something is listening, project wired -> port mismatch or a stale build; restart the dev server
 *   - nothing is listening anywhere       -> there is no app running; start it
 *
 * Pure: everything it needs is passed in, so the probe that discovers listening ports stays out of
 * the hot resolve() path and this stays unit-testable.
 */

import { NoSessionReason } from '@reticlehq/core/telemetry';
import { RETICLE_DEFAULT_PORT, redactUrl } from '@reticlehq/core';

import { leaseCaveat, type LeaseBrowserState } from './presence/lease-availability.js';
import { DEV_SERVER_PORTS } from '@/command/cli/ports/resolve/cli-port.js';
import { siblingListenerNote } from '@/command/cli/ports/sibling-ports.js';
import { STALL_AFTER_MS } from './stall-clock.js';
import { departedPortGone } from './no-session-next-action.js';
import { pageTornDownWhileOn } from '@reticlehq/engine/evidence/page-teardown.js';

export interface NoSessionFacts {
  /** Whether ANY session has connected to this daemon since it booted. */
  everConnected: boolean;
  /** Whether this project has been through `reticle init` (a .reticle.json / projectId is present). */
  initialized: boolean;
  /** Localhost ports with something listening that looks like a dev server. */
  listening: readonly number[];
  /**
   * Ports that ACCEPTED a connection and then answered nothing inside the probe budget.
   *
   * Not dev servers as far as the probe knows, and absolutely not absent. An SSR framework
   * compiling its first route lands here every time, and calling that "nothing is listening" told a
   * reporter to start a Nuxt server that was already serving — advice that would have hit their dev
   * lock. Named in the message so the reader can tell the two apart.
   */
  slowListeners?: readonly number[];
  /**
   * Ports that processes in this project's folder listen on, and the scan did not hear a page on.
   *
   * Never a place to send the agent, so never in `listening`: agent tools run in this folder and
   * listen too, and one serves a page. An agent-browser viewer in `listening` produced "just open
   * http://localhost:<port>" while the app was not running (reticle#1543). What these ports prove
   * is less: the answer cannot say that nothing is listening.
   */
  folderListeners?: readonly number[];
  /** The port this daemon is on — half of the mismatch the old message asked about. */
  port: number;
  /**
   * What the caller knows about the Chromium a lease would drive.
   *
   * Every branch below offers `reticle_lease` as the way not to wait for a human. When that browser
   * is missing or at a revision this Playwright will not use, the offer is the one thing that cannot
   * help — and it was being made by the same output that had just diagnosed exactly that. Optional:
   * absent means the caller did not probe, which is not evidence the browser is missing.
   */
  leaseBrowser?: LeaseBrowserState | undefined;
  /**
   * The directory `initialized` was decided in, named in the message when it is known.
   *
   * "There is no `.reticle.json`" is only ever true OF A DIRECTORY, and a reader who cannot see
   * which one has to guess whether the claim is about their app at all — reported by someone whose
   * app lives in `src/admin` while the daemon stands at the repo root.
   */
  directory?: string;
  /**
   * This daemon has reaped at least one EXPIRED pooled lease.
   *
   * Deliberately not "the session that just vanished was that lease" — nothing knows that. It is
   * evidence, not proof, and the message below is worded accordingly.
   */
  leaseExpired?: boolean;
  /**
   * The port `.reticle.json` configures for this project, when there is one.
   *
   * Half of a mismatch the daemon can settle rather than hint at: it knows the port it bound, and
   * this is the number the app's SDK was built to dial. `doctor` already compares them and prints a
   * precise line; the agent reading `why` was getting "check that the port matches" instead.
   *
   * Absent means no config, or one without a port, which is NOT a mismatch: a plugin-wired app has
   * no `.reticle.json` at all and is working perfectly.
   */
  projectPort?: number;
  /**
   * An app HAS connected on this port for this project before — read from durable state, not from
   * this process.
   *
   * `everConnected` is a per-process boolean, and daemons are short-lived by design: they idle out
   * and respawn. So a fresh daemon said it had "never seen one" seconds after its predecessor served
   * a session, and the reader was sent hunting a `.reticle.json` that was never missing. The two
   * claims mean opposite things — one is evidence about an install, the other is a fact about a
   * process that booted four seconds ago — and only this one can tell them apart.
   */
  previouslyConnected?: boolean;
  /**
   * The bridge refused the last hello on its token.
   *
   * The only POSITIVE evidence in this whole structure. Every other fact here is an absence being
   * interpreted — nothing listening, no config, nobody connected — but only an SDK dials the
   * bridge, so a refused hello proves the app is running, instrumented, and pointed at this daemon.
   *
   * It outranks everything, including `everConnected`. Without it the daemon answered "one WAS
   * connected to this daemon earlier … the tab was closed, navigated away, or hard-reloaded" about
   * a page that was being turned away on every attempt, and the reader goes looking at browsers.
   * `noteClosure(WS_CLOSE_REASON.AUTH_FAILED)` has recorded this for a while and the NEXT ACTION
   * already read it; the message did not.
   */
  authRefused?: boolean;
  /**
   * The bridge refused the last hello for something OTHER than its token — a protocol number out of
   * range, or a hello that failed the wire schema outright — and nothing has connected since.
   *
   * The same positive evidence as `authRefused`, with a different fix. Without it the daemon had
   * recorded the refusal and `init` still ended on "the SDK is in the page and never dialled the
   * bridge", about a page that dialled and was turned away. `reason` follows the `cause — fix`
   * shape the bridge writes; the page and project are what the refused hello said about itself.
   */
  helloRefused?: { reason: string; url?: string; projectId?: string };
  /**
   * The framework `.reticle.json` declares, when there is one.
   *
   * Used to RANK the causes rather than to print a static differential. Nuxt is the case that made
   * the difference: it does not register a new plugin on HMR, so a dev server older than the wiring
   * is the single most likely cause there — and `reticle init` says so at install time while the
   * hint the agent reads hours later never mentioned it.
   */
  framework?: string;
  /**
   * The project is a desktop shell (Electron, Tauri), read from the project the way `doctor` reads it.
   *
   * Its page exists only inside its own window, so every "open the app's URL in a browser" and
   * every lease offer below is the wrong move there: it loads the renderer without the shell's IPC
   * bridge or native APIs, which is not the app being verified. Absent means web.
   */
  desktop?: boolean;
  /**
   * `.reticle.json` files found OUTSIDE this daemon's directory — a workspace app, a repo root.
   *
   * Editors launch MCP servers from wherever they like, and the config then sits under the app
   * package while the daemon stands in the user's home. The old message read that as "this project
   * has no SDK" and sent a working install back through `reticle init`.
   */
  configsElsewhere?: readonly { directory: string; projectId?: string }[];
  /**
   * Every directory the config search actually checked.
   *
   * "There is no `.reticle.json`" is unfalsifiable without it, and the claim was wrong often enough
   * that a reader deserves to check it.
   */
  searchedDirectories?: readonly string[];
  /**
   * How long this daemon has been running with no app connected, in milliseconds.
   *
   * Present only when the stall clock is active and no app has arrived. Used to surface "the
   * install never finished" to the user-facing diagnosis rather than only to telemetry.
   */
  daemonUpMs?: number;
  /**
   * Well-known Reticle ports other than `port` that currently accept a connection.
   *
   * Remaining half of #261. We cannot see an SDK dialling a port we are not on, but we can see that
   * a well-known Reticle port has a listener. That is an observation: somebody else's daemon, another
   * project, and an unrelated process all look the same from here. The sentence that reports it
   * names the ports and refuses the conclusion. Absent or empty means nothing else was listening,
   * which is the common case and must not gain a paragraph.
   */
  siblingListeners?: readonly number[];
  /**
   * The URL of the session that most recently disappeared, when the tombstone still holds it.
   *
   * A route that 500s tears the page down and the SDK never reconnects. `everConnected` already
   * knew a tab HAD been here; without this the diagnosis could not say WHERE, so a server error
   * and a closed tab read as the same empty list (#808). Absent when nothing was ever connected,
   * or the ring has forgotten — inventing a URL is worse than the silence this exists to end.
   */
  lastKnownUrl?: string;
  /**
   * Where the departed tab was seen heading, when the SDK reported a navigation just before the
   * socket closed (#1256). Separate from `lastKnownUrl` — the old origin — because the 5xx probe
   * and successor matching need the page the tab was ON, while the diagnosis needs where it was
   * GOING. Absent unless the departure note arrived fresh.
   */
  departedTo?: string;
  /**
   * What a plain GET of `lastKnownUrl` answered, done out of band by the watch after the session
   * went. The one fact that separates a server error from a closed tab and from an install
   * problem (#808, option 3). Present only when the fetch got an HTTP status back — a failed or
   * timed-out fetch is no fact, and this stays absent rather than guessing.
   */
  lastKnownStatus?: number;
}

/** How every hello-refusal reason the bridge records separates its cause from its fix. */
const CAUSE_FIX_SEPARATOR = ' — ';

/** The lowest HTTP status that means the server itself failed to answer the route. */
const SERVER_ERROR_FLOOR = 500;

/** The one framework whose most likely cause differs from every other framework's. */
const NUXT = 'nuxt';

/**
 * Every branch ends with this, and `recoveryFor` keys on it to suppress the generic no-session
 * recovery: a message that already carries its own next action must not be handed a second, more
 * generic one that contradicts it.
 */
export const SELF_RECOVERING_MARKER =
  'Then call reticle_session { action: "list" } again — it will appear within a second of the page loading.';
const RETRY = SELF_RECOVERING_MARKER;

/**
 * The no-shell path, for the branches where a BLIND lease would be wrong.
 *
 * A lease opens a URL, so offering one while nothing is listening is offering to open nothing —
 * which is why these branches deliberately withheld it, and a test pins that. But withholding it
 * left an agent with no CLI holding no path at all: reported from Windows, where the MCP server was
 * registered and every tool advertised while no `reticle` binary existed on disk, so every remedy
 * offered was a shell command that could not be run.
 *
 * The resolution is the ORDER, not the offer. Get the URL first — which these branches already tell
 * the reader to do — and then the lease is the way to open it without a shell.
 */
const URL_THEN_LEASE =
  'Once you have that URL, open it with reticle_lease {action:"acquire", url} rather than a shell ' +
  'command — it needs no CLI on PATH (reach it with reticle_run {tool:"reticle_lease"} if it is ' +
  'not advertised directly).';

/**
 * The lease advice, with the reason it cannot be taken when that is the case.
 *
 * A function rather than a constant so the caveat cannot be forgotten at one of the six sites that
 * offer the lease — which is exactly how the offer came to be made by the command that had already
 * diagnosed the problem.
 */
function leaseAdvice(base: string, facts: NoSessionFacts): string {
  if (true === facts.desktop) {
    return DESKTOP_NO_BROWSER;
  }
  const caveat = leaseCaveat(facts.leaseBrowser);
  return caveat === undefined ? base : `${base} ${caveat}`;
}

/**
 * The way out that needs no human at all.
 *
 * Offered here when the app is known to carry the SDK. An app that carries none is offered
 * {@link ZERO_INSTALL} instead, which says what a lease on it can and cannot see.
 */
const SELF_SERVE =
  'You do not have to wait for the human: reticle_lease {action:"acquire", url} opens a browser ' +
  'Reticle drives itself, and returns a sessionId you can use immediately (reach it with ' +
  'reticle_run {tool:"reticle_lease"} if it is not advertised directly; release it when you finish).';

/**
 * The way past an app nobody wired, without waiting for the wiring.
 *
 * A lease on a page that never dials in hands it the zero-install reader, so an MCP-only install
 * (a plugin, a hand-written `npx … mcp` config — `init` never ran) still gets a verdict on the first
 * call instead of a diagnosis it stops at. The URL and the command live in the next action.
 */
const ZERO_INSTALL =
  'You can get a verdict NOW with nothing installed: reticle_lease on the app URL supplies the ' +
  'SDK itself (no component state or source file:line until it is wired) — the next action names it.';

/** The hedge that is true for every vanished tab we did not watch leave. */
const TAB_GONE_WHAT = 'The tab was closed, navigated away, or hard-reloaded.';

/**
 * What happened to the tab, with the last URL named when we still hold it.
 *
 * Without the URL this is the sentence the field has always seen. With it, a route that tore the
 * page down is no longer the same dead end as "the human closed the tab".
 */
function tabGoneWhat(url: string | undefined): string {
  if (undefined === url || '' === url) {
    return TAB_GONE_WHAT;
  }
  const torn = pageTornDownWhileOn(url);
  const first = torn.charAt(0);
  if ('' === first) {
    return TAB_GONE_WHAT;
  }
  return `${first.toUpperCase()}${torn.slice(1)}. ${TAB_GONE_WHAT}`;
}

/**
 * The one cause that produces a PERFECTLY healthy everything and still never connects.
 *
 * The SDK refuses to dial from a page that is not on localhost unless `allowNonLocalhost` is set.
 * That is deliberate — Reticle must not be reachable from a page it does not trust — but the refusal
 * happens page-side, so the daemon sees only silence, `doctor` sees only a healthy daemon, and every
 * checklist item passes. Reported from the field by an agent on a hosts-file alias (the normal setup
 * for white-label and multi-tenant apps): the whole setup was lost to a flag named in no checklist,
 * and `init`'s own fallback snippet guards on `hostname === 'localhost'`, so on such a host the
 * connect never runs and there is not even a console line to find.
 *
 * Only offered on the wired-and-listening branch: that is where a correctly installed app that
 * cannot connect actually lands.
 */
const NON_LOCALHOST_GATE =
  'One more cause that leaves every other check healthy: if the app is served on anything other ' +
  'than localhost (a hosts-file alias, a LAN IP, a tunnel), the SDK refuses to connect unless it ' +
  'is given `allowNonLocalhost: true` AND a pairing token — the flag alone is NOT sufficient off ' +
  'localhost, which cost one reporter their whole setup until they read our compiled SDK by hand. ' +
  'The token is the one in `~/.reticle/pairing-token`, passed as `token` to the same connect(). ' +
  'The refusal is page-side, so nothing here can see it: check the browser console for that ' +
  "message and pass both in the app's reticle.connect().";

/**
 * The causes for an app that is wired and still silent.
 *
 * Every one of these is indistinguishable from "no SDK installed" from every surface an agent can
 * reach, so a message that names only a missing SDK and a wrong port hands the agent the wrong
 * differential — which ends with it reporting Reticle as unwired on an app that is correctly wired.
 */
const REAL_CAUSES =
  'Causes that produce exactly this and are NOT a port problem, in the order they actually occur: ' +
  '(a) the SDK is in the bundle but `connect()` is never reached — a dev-mode guard or a missing ' +
  'runtime-config value returning early, which emits nothing at all, so grep the app for the ' +
  'connect call and confirm it runs; (b) the dev server was started BEFORE the Reticle plugin was ' +
  'added, so it is not in the bundle at all — restart the dev server, do not rely on HMR; ' +
  '(c) a peer dependency is missing, typically `@reticlehq/react` in a non-React app, so the ' +
  "dynamic import fails silently; (d) this daemon's working directory is not the project, so it is " +
  'scoped to the wrong app entirely — check the directory named above is really where your app ' +
  'lives.';

/** Nuxt's most likely cause is (b), and Nuxt is the framework where it is nearly certain. */
const NUXT_STALE_BUNDLE =
  'This project is Nuxt: the most likely cause by a distance is a dev server that predates the ' +
  'Reticle plugin. Nuxt does NOT register a newly added plugin on HMR, so the running bundle ' +
  'carries no SDK however correct the config is — STOP and restart `nuxt dev`, then reload the ' +
  'page, before investigating anything else.';

/**
 * The lead when durable state proves this project has connected on this port before.
 *
 * Durable state outranks this process: a daemon that has served nothing since boot must not name a
 * port mismatch as the likely cause when it holds a record of this project connecting on this port.
 */
const RESTARTED_LEAD =
  'no browser session connected. This daemon has served none since it started, but it is a NEW ' +
  'process — an app for this project HAS connected on this port before, which is recorded ' +
  'durably. So the wiring is correct and the port is correct: what is failing now is the SDK ' +
  'reaching initialise on the page.';

/** Why the obvious move is the wrong one here. Reasoning, so it rides in the detail. */
const DO_NOT_REINSTALL =
  'Re-running the install is the wrong move here: it cannot help on a project that has ' +
  'demonstrably connected, and it can overwrite a working config.';

/**
 * The ports the scan actually covers, rendered for the message.
 *
 * Derived from DEV_SERVER_PORTS rather than re-typed: a message that lists ports the scan does not
 * check, or omits ones it does, is a new version of the same defect — a confident claim about
 * evidence that was never gathered.
 */
const SCANNED_PORTS = [...DEV_SERVER_PORTS].join(', ');

/**
 * The project's own sources the scan adds to the well-known list (reticle#1367, reticle#1543).
 *
 * Named in the "nothing else" sentences so that "the scan is partial" says what it did check.
 */
const PROJECT_PORT_SOURCES =
  "the port in this project's dev script, `.env` files and compose file, and the ports of earlier sessions";

/**
 * How to say "open the app" to an agent that may have no `reticle` binary.
 *
 * Reticle registers its MCP server as `npx @reticlehq/server mcp`, so the ordinary install puts
 * NOTHING on PATH: a remedy naming a bare `reticle` binary is unrunnable on most machines that read
 * it — and a half-failed install can advertise every tool while no CLI exists on disk. So every
 * remedy here has to be a command that works from a bare npm environment.
 *
 * Init-time messages keep the short form on purpose: there, the reader is already running the CLI.
 */
const OPEN_CMD = '`npx @reticlehq/server open <url>`';
const OPEN_CMD_BARE = '`npx @reticlehq/server open`';
const INIT_CMD = '`npx @reticlehq/server init`';

/**
 * The one sentence that stops the scan lying about a server that is running.
 *
 * A port that accepted a connection and then said nothing is evidence FOR the app being up, not
 * against it, and it has to be read before the "nothing is listening" sentence rather than after —
 * the reader acts on the first claim.
 */
function slowListenerClause(facts: NoSessionFacts, after = ''): string {
  const slow = facts.slowListeners ?? [];
  if (0 === slow.length) {
    return '';
  }
  const ports = slow.join(', ');
  const subject = 1 === slow.length ? `Port ${ports} ACCEPTED` : `Ports ${ports} ACCEPTED`;
  return (
    `${subject} a connection but did not answer in time, which is what a server-rendered dev ` +
    'server compiling its first route looks like — so something IS running there and you should ' +
    `open it rather than start it.${after}`
  );
}

/**
 * The commonest first-run state there is (#320).
 *
 * Reticle sees a page only once a browser has LOADED it, so a wired app that nobody has opened
 * produces exactly the same empty list as a broken install.
 */
const OPEN_THE_APP =
  'Reticle only ever sees a page that is LOADED, so the commonest cause by a distance is that no ' +
  `browser has opened the app yet: run ${OPEN_CMD} with the app's own URL (or ask the ` +
  'human to open it).';

/**
 * The desktop twin of OPEN_THE_APP. A desktop app's page exists only inside its own window, and the
 * guidance used to send an Electron user to a browser URL — which reaches the renderer's dev server
 * and none of the app around it.
 */
const DESKTOP_OPEN_THE_APP =
  'This is a desktop app, and Reticle sees it only from inside its own window, so the commonest ' +
  'cause by a distance is that the desktop app is not running: start it yourself, in the ' +
  "background, with the project's desktop dev command (the script that runs `tauri dev`, " +
  '`electron-vite dev`, `electron-forge start` or `electron .`), not the plain web dev server.';

/** Why the browser and lease routes are withheld for a desktop app. Replaces the lease offer. */
const DESKTOP_NO_BROWSER =
  'Do not open its URL in a browser or with a lease: that loads the renderer outside the desktop ' +
  'shell, without its IPC bridge or native APIs, so it is not the app you are verifying.';

function openTheApp(facts: NoSessionFacts): string {
  return true === facts.desktop ? DESKTOP_OPEN_THE_APP : OPEN_THE_APP;
}

/** The "(or run open)" aside — a desktop window is reopened by the app, not by a browser command. */
function orOpenCommand(facts: NoSessionFacts): string {
  return true === facts.desktop ? '' : ` (or run ${OPEN_CMD_BARE})`;
}

/**
 * The start advice's lead when processes in this folder listen. Empty when none do.
 *
 * Names ports and no URL. It ends where the caller's "start it" begins, so an agent whose listeners
 * are only its own tools still gets the app started.
 */
function folderListenerClause(facts: NoSessionFacts): string {
  const ports = facts.folderListeners ?? [];
  if (0 === ports.length) {
    return '';
  }
  const named = ports.map((port) => `:${String(port)}`).join(', ');
  return (
    `No port Reticle scans serves a page, but processes in this folder listen on ${named}. ` +
    'Reticle cannot tell if one is this app, because agent tools listen here too. ' +
    'If one of them IS this app, open its URL. If none is, '
  );
}

/**
 * What a machine-wide port scan can and cannot say.
 *
 * It finds listeners anywhere on localhost and knows nothing about who owns them. On a machine
 * running more than one repo — the normal case — "something is listening, so this project's server
 * is up and never dialled" is unsound: those ports can belong to anything, and the app's own port
 * may not be in the scanned set at all.
 */
function unattributedListeners(facts: NoSessionFacts): string {
  const { listening } = facts;
  const folder = facts.folderListeners ?? [];
  if (0 < folder.length && 0 === listening.length) {
    const named = folder.map((port) => `:${String(port)}`).join(', ');
    return (
      `No port the scan covers serves a page, but processes in this folder listen on ${named}. ` +
      'Reticle cannot tell if one is this app, because agent tools listen here too.'
    );
  }
  if (0 === listening.length) {
    return (
      `No listener found that I can attribute to this project: the scan covers ${SCANNED_PORTS} ` +
      'across the whole machine, so an app on any other port is invisible to it.'
    );
  }
  return (
    `Something is listening on port ${listening.join(', ')}, but I cannot attribute any of it to ` +
    `this project: that is a machine-wide scan of ${SCANNED_PORTS}, so on a machine running more ` +
    "than one repo those are as likely to be somebody else's dev server, and the app's own port " +
    'may not be in the set at all. Treat them as unattributed rather than as evidence.'
  );
}

/**
 * The mismatch, stated with both numbers, when we can actually see one. Empty otherwise.
 *
 * Leading space so the caller can concatenate it unconditionally without producing a double space
 * in the common case where there is nothing to say.
 */
function portMismatchClause(facts: NoSessionFacts): string {
  const configured = facts.projectPort;
  // No port in the config: the SDK dials the default. The MCP server moves the daemon off it when
  // another program holds it, and the app was left dialling the default with nothing said.
  if (configured === undefined && RETICLE_DEFAULT_PORT !== facts.port) {
    const port = String(facts.port);
    const usual = String(RETICLE_DEFAULT_PORT);
    return (
      ` This daemon is on ${port}, not on ${usual}, the port an app dials when its build names no` +
      ` other. Reticle moves off ${usual} when another program holds it. Either free ${usual} and` +
      ` restart the daemon there, or set port ${port} in \`.reticle.json\` and restart the dev server.`
    );
  }
  if (configured === undefined || configured === facts.port) {
    return '';
  }
  return (
    ` They already disagree: \`.reticle.json\` says port ${String(configured)} and this daemon is` +
    ` on ${String(facts.port)}, so the SDK is dialling ${String(configured)} and nothing is there.` +
    ` Either restart the daemon on ${String(configured)}, or update \`.reticle.json\` to` +
    ` ${String(facts.port)} and restart the dev server so the app picks it up.`
  );
}

/**
 * A listener on a well-known Reticle port we did not bind. Observation, not a cause.
 *
 * Leading space so the caller can concatenate it unconditionally. Empty when there is nothing to
 * say, including when the occupied sibling is already the configured-port mismatch — that sentence
 * already named both numbers, and repeating 4460 as a second "cause" would overclaim.
 */
function siblingListenerClause(facts: NoSessionFacts): string {
  const occupied = facts.siblingListeners ?? [];
  if (0 === occupied.length) {
    return '';
  }
  const mismatch = facts.projectPort;
  const extra =
    mismatch !== undefined && mismatch !== facts.port
      ? occupied.filter((port) => port !== mismatch)
      : occupied;
  const note = siblingListenerNote(facts.port, extra);
  return note === undefined ? '' : ` ${note}`;
}

/**
 * The tail every "the app is wired and silent" branch ends with, ranked.
 *
 * One place, because the ranking is the whole fix: a hint that lists "no server", "no SDK" and
 * "no tab" at equal weight is a hint the reader has to rank itself, with strictly less evidence
 * than the daemon has.
 */
function rankedCauses(facts: NoSessionFacts): string {
  const nuxt = facts.framework?.toLowerCase() === NUXT ? `${NUXT_STALE_BUNDLE} ` : '';
  return (
    `${nuxt}${REAL_CAUSES} If none of those, the app may be dialling a different daemon than this ` +
    `one (on ${String(facts.port)}): check the app's reticle port matches ` +
    `${String(facts.port)}.${portMismatchClause(facts)}${siblingListenerClause(facts)} ${NON_LOCALHOST_GATE}`
  );
}

/**
 * The scope answer, when the config was somewhere else all along.
 *
 * This OUTRANKS every "you may have no SDK" sentence in this file, because it is positive evidence:
 * a `.reticle.json` in `apps/web` means that app has been through `init` whatever the daemon's own
 * directory looks like. Naming the directories rather than adopting one is deliberate — several
 * configs means several projects, and choosing silently is how an agent gets a confident verdict
 * about an app it never touched.
 */
function configsElsewhereClause(facts: NoSessionFacts): string {
  const configs = facts.configsElsewhere ?? [];
  if (0 === configs.length) {
    return '';
  }
  const named = configs
    .map((c) => (c.projectId === undefined ? c.directory : `${c.directory} ('${c.projectId}')`))
    .join(', ');
  return (
    `A \`.reticle.json\` IS in another folder than this daemon's: ${named}. So the app is wired ` +
    'and this is a SCOPE problem, not an install problem. Restart the daemon from the ' +
    "app's directory (or point it there) rather than installing anything."
  );
}

/** Where we looked, when we found nothing. An absence nobody can check is not evidence. */
function searchedClause(facts: NoSessionFacts): string {
  const searched = facts.searchedDirectories ?? [];
  if (0 === searched.length) {
    return '';
  }
  if ((facts.configsElsewhere ?? []).length > 0) {
    return '';
  }
  return ` I looked in: ${searched.join(', ')}. If your app is not in that list, that is the answer — this daemon is standing somewhere else.`;
}

/**
 * A leading sentence when the daemon has been up long enough that no app is coming.
 *
 * Only fires for a WIRED project (initialized) that has NEVER connected and is past the
 * threshold. An unwired project already names the install gap as its primary cause; adding a time
 * sentence there would double-blame.
 */
function stallClause(facts: NoSessionFacts): string {
  const { daemonUpMs, initialized, everConnected } = facts;
  if (everConnected) {
    return '';
  }
  if (!initialized) {
    return '';
  }
  if (daemonUpMs === undefined || daemonUpMs < STALL_AFTER_MS) {
    return '';
  }
  const minutes = Math.round(daemonUpMs / 60_000);
  return (
    `This daemon has been running for ${String(minutes)} minutes and no app has connected. ` +
    'The most likely cause is that the dev server was not restarted after adding the Reticle ' +
    'plugin, so the running bundle carries no SDK. Restart the dev server first. '
  );
}

function alreadyListeningClause(listening: readonly number[]): string {
  if (0 === listening.length) {
    return '';
  }
  if (1 === listening.length) {
    const port = listening[0];
    return (
      ` Something is serving a page on :${String(port)}; it may not be this app — just open ` +
      `http://localhost:${String(port)} rather than starting a second stack.`
    );
  }
  const ports = listening.map((p) => `:${String(p)}`).join(', ');
  return (
    ` Something is serving a page on ${ports}; those listeners may not be this ` +
    'app — open the URL that belongs to this project rather than starting a second stack.'
  );
}

/**
 * The diagnosis, and the CODE for the branch that produced it.
 *
 * The prose alone is not enough to tell the branches apart afterwards: "restarted the dev server
 * and it still did not connect" and "never started the app" need opposite fixes and read as the
 * same absence (#615).
 *
 * One function returning both, rather than a classifier beside the writer. A reason computed
 * separately would drift from the sentence the user is actually shown, and then the metric would
 * describe a diagnosis nobody received.
 */
export function explainNoSession(facts: NoSessionFacts): {
  reason: NoSessionReason;
  message: string;
  detail?: string;
} {
  const { everConnected, initialized, listening, port } = facts;
  // Named when known: a claim about a missing file is a claim about ONE directory.
  const where =
    facts.directory === undefined
      ? 'the directory this daemon is running in'
      : `the directory this daemon is running in (${facts.directory})`;

  // Before everything, including `everConnected`: a refusal is the only positive evidence here,
  // and it is CURRENT. Every branch below reasons from an absence, and an absence cannot outrank
  // a page that dialled this daemon and was turned away.
  if (true === facts.authRefused) {
    return reason(
      NoSessionReason.AUTH_REFUSED,
      'no browser session connected, and the reason is not the app: this daemon REFUSED the last ' +
        'page that dialled it, because the pairing token it presented is not the one this daemon ' +
        'holds. Only an SDK dials the bridge, so the wiring is correct and the app is running. ' +
        'Restart the dev server so it picks up the current token.',
      'The token is read by the build plugin when the dev server STARTS, so the usual cause is a ' +
        'daemon restarted (or a `~/.reticle` cleared) after the dev server was already up. If the ' +
        'two were started from different environments — an editor spawning the MCP server globally ' +
        'while the dev server runs from a shell — they can be reading different `~/.reticle` ' +
        'directories instead. The page says the same thing in the browser console.',
    );
  }

  // Beside the token refusal and for the same reason: a turned-away hello is current, positive
  // evidence, and every branch below reasons from an absence.
  if (facts.helloRefused !== undefined) {
    const { reason: said, url, projectId } = facts.helloRefused;
    const split = said.indexOf(CAUSE_FIX_SEPARATOR);
    const cause = -1 === split ? said : said.slice(0, split);
    const fix = -1 === split ? undefined : said.slice(split + CAUSE_FIX_SEPARATOR.length);
    const page = undefined === url || '' === url ? 'a page' : `the page at ${url}`;
    const project = undefined === projectId ? '' : ` (project ${projectId})`;
    return reason(
      // ponytail: shares the token refusal's code, because a new code is a telemetry wire change
      // and that surface has its own owner; split it out as `hello_refused` there.
      NoSessionReason.AUTH_REFUSED,
      `no browser session connected: ${page}${project} dialled this daemon and was REFUSED ` +
        `because ${cause}${undefined === fix ? '' : `; fix: ${fix}`}. Only an SDK dials the ` +
        'bridge, so the app is running and instrumented — do not go looking for a stopped dev server.',
    );
  }

  if (everConnected) {
    // A reaped lease first, because it is the one cause with POSITIVE evidence behind it. Calling
    // it "the tab was closed, ask the human to reopen the app" is wrong on every clause (#157):
    // there is no human tab, and the recovery that works goes unmentioned.
    //
    // No hedge, because none is needed: `leaseExpired` names the session that actually departed
    // (#611), so this branch is only reached when the thing that vanished WAS the lease.
    if (true === facts.leaseExpired) {
      return reason(
        NoSessionReason.LEASE_EXPIRED,
        'no browser session connected, but one WAS connected to this daemon earlier, so the wiring ' +
          'is correct. The session that went away was a pooled lease and it aged out. Re-acquire ' +
          `with reticle_lease {action:"acquire", url} and carry on. ${RETRY}`,
        'A lease is a headless context, not a human tab, and it takes its cookies with it, so an ' +
          `authenticated app needs signing in again.${alreadyListeningClause(listening)}`,
      );
    }
    // Ranked above TAB_GONE because it is not an absence: the route itself answered. A tab that a
    // 5xx tore down and a tab a human closed produce the same empty list, and until the watch asked
    // the route, they produced the same sentence. Present tense throughout — "answers ... right
    // now" — because a 500 now does not prove the teardown was a 500 then, and saying so would
    // turn an observation into a story.
    if (
      facts.lastKnownStatus !== undefined &&
      facts.lastKnownStatus >= SERVER_ERROR_FLOOR &&
      facts.lastKnownUrl !== undefined &&
      '' !== facts.lastKnownUrl
    ) {
      return reason(
        NoSessionReason.ROUTE_SERVER_ERROR,
        'no browser session connected, but one WAS connected to this daemon earlier, so the wiring ' +
          `is correct. The page was torn down while on ${facts.lastKnownUrl}, and that route answers ` +
          `HTTP ${String(facts.lastKnownStatus)} right now — a server error in the app, not a closed ` +
          'tab and not an install problem. A route that throws server-side tears the page down and ' +
          'the SDK cannot reconnect to it. Fix the route, then reload the tab' +
          `${orOpenCommand(facts)}.${alreadyListeningClause(listening)} ${RETRY}`,
      );
    }
    // Ranked above TAB_GONE because it is not a hedge: the SDK reported the departure while the
    // old document was still alive, so this is where the tab WENT rather than one of several
    // opposite situations. Ranked below ROUTE_SERVER_ERROR because that branch names a defect in
    // the app itself. Only reached when the departure note arrived fresh — a stale note is no
    // fact, and the tombstone already refused to carry one (#1256).
    if (facts.departedTo !== undefined && '' !== facts.departedTo) {
      return reason(
        NoSessionReason.NAVIGATED_AWAY,
        'no browser session connected, but one WAS connected to this daemon earlier, so the wiring ' +
          // Redacted: a redirect target can carry credentials (OAuth callbacks, reset links), and
          // this message is agent-facing. The raw value stays on the tombstone for matching.
          `is correct. The page navigated away to ${redactUrl(facts.departedTo)} just before the ` +
          'connection closed — that is where the tab went, not a closed tab and not an install ' +
          `problem. Ask the human to go back to the app${orOpenCommand(facts)}, or reload the tab. ` +
          `${leaseAdvice(SELF_SERVE, facts)} ${RETRY}`,
        alreadyListeningClause(listening).trim(),
      );
    }
    // The dev server that served this session has stopped: the departed session's own port no
    // longer answers, so "ask the human to reopen the app" points at a dead socket. Keyed on that
    // port, as the next action is (#1421) — the prose and the executable half agree on the story.
    // No "already listening" clause: whatever else answers is not where this app was.
    if (facts.lastKnownUrl !== undefined && departedPortGone(facts)) {
      return reason(
        NoSessionReason.TAB_GONE,
        'no browser session connected, but one WAS connected to this daemon earlier, so the wiring ' +
          `is correct. ${tabGoneWhat(facts.lastKnownUrl)} The dev server that served it has stopped ` +
          '— nothing answers on that port any more — so start the app again (the command is in ' +
          `\`next_action\`). ${RETRY}`,
      );
    }
    return reason(
      NoSessionReason.TAB_GONE,
      'no browser session connected, but one WAS connected to this daemon earlier, so the wiring ' +
        `is correct. ${tabGoneWhat(facts.lastKnownUrl)} Ask the human to reopen ` +
        `the app${orOpenCommand(facts)}, or reload the tab. ${leaseAdvice(SELF_SERVE, facts)} ${RETRY}`,
      alreadyListeningClause(listening).trim(),
    );
  }

  // Ranked ahead of every "we have never seen one" branch below, because it is the one fact that
  // OUTRANKS them: those branches all reason from an absence, and this reasons from a recorded
  // connection. It is also the branch that stops the daemon contradicting itself — a hint that the
  // wiring is unproven, printed by a daemon holding proof that it is.
  if (true === facts.previouslyConnected) {
    const listeners =
      0 === listening.length
        ? `${unattributedListeners(facts)} If the dev server is not running, start it first ` +
          '(the command is in `next_action`).'
        : unattributedListeners(facts);
    return reason(
      NoSessionReason.APP_NOT_REOPENED,
      `${RESTARTED_LEAD} ${openTheApp(facts)} ${leaseAdvice(SELF_SERVE, facts)} ${RETRY}`,
      `${DO_NOT_REINSTALL} ${listeners} ${rankedCauses(facts)}`,
    );
  }

  // A config found elsewhere outranks every "you may have no SDK" branch below: those reason from
  // an absence in ONE directory, and this is a file we read in another. Ranked here so the reader is
  // never sent through an install on a project that has demonstrably been installed.
  if (!initialized && (facts.configsElsewhere ?? []).length > 0) {
    return reason(
      NoSessionReason.CONFIG_ELSEWHERE,
      'no browser session connected, and no session of this project has connected to this daemon yet. ' +
        `${configsElsewhereClause(facts)} ${openTheApp(facts)} ${leaseAdvice(SELF_SERVE, facts)} ${RETRY}`,
      'This daemon was started somewhere that is not the project, which is the normal outcome when ' +
        `an editor launches it from your home directory. ${unattributedListeners(facts)} ` +
        `${rankedCauses(facts)}`,
    );
  }

  if (0 === listening.length) {
    // Lead with the stronger EVIDENCE, and do not overstate what it is.
    //
    // `initialized` is one thing only: whether a `.reticle.json` sits in the directory this daemon
    // is running in. It is NOT "this project has never been through `reticle init`", and the two
    // come apart constantly — a monorepo whose daemon runs at the root while the app lives in
    // `apps/web`, or any app wired by the babel/vite plugin rather than by `init`. An earlier
    // version of this branch asserted the strong claim and led with it, on the reasoning that it was
    // a certainty while the port scan was a guess. It is not a certainty. Caught driving Reticle's
    // OWN repo, where the message told an agent the project had never been through `init` about a
    // fixture that is instrumented and working — "the one sentence I was most likely to act on was
    // wrong", which is the exact failure this whole file exists to prevent.
    //
    // So: report what was actually checked, name the directory, and name the case where the absence
    // is expected rather than diagnostic.
    if (!initialized) {
      return reason(
        NoSessionReason.NO_LISTENER_NO_CONFIG,
        'no browser session connected. Two things to weigh, and neither of them is proof. ' +
          `(1) ${slowListenerClause(facts, ' Setting that aside: ')}${
            folderListenerClause(facts) ||
            'Nothing is listening on the ports Reticle scans, so the dev server may not be running: '
          }START IT YOURSELF, in the background, using the command ` +
          'in `next_action`, and tell the human in one line that it is running. ' +
          `(2) There is no \`.reticle.json\` in ${where}, which is the file ${INIT_CMD} writes, so ` +
          `the app may carry no Reticle SDK. Check the app's OWN directory before re-running it. ` +
          `${ZERO_INSTALL} ${RETRY}`,
        `The scan covers ${SCANNED_PORTS}, plus ${PROJECT_PORT_SOURCES}, and nothing else, so a server on any other port is ` +
          'invisible to it: if the app IS running, ask for its URL rather than assuming it is down, ' +
          `and open it with ${OPEN_CMD}. The missing config is not proof either — in a monorepo the ` +
          'daemon often runs at the root while the app lives in a subdirectory, and an app wired by ' +
          'the Vite or Babel plugin carries the SDK without that file at all.' +
          `${searchedClause(facts)}${siblingListenerClause(facts)} ${leaseAdvice(URL_THEN_LEASE, facts)}`,
      );
    }
    // A wired project whose own port accepted a connection and answered nothing yet is compiling,
    // not down. "Start it yourself" here starts a second dev server.
    if ((facts.slowListeners ?? []).length > 0) {
      return reason(
        NoSessionReason.NO_LISTENER,
        `${stallClause(facts)}no browser session connected, and no session of this project has connected to this daemon yet. ` +
          `${slowListenerClause(facts)} Do not start a second dev server. ` +
          `Wait for the first compile to finish, then open the app (the command is in \`next_action\`). ${RETRY}`,
        `${leaseAdvice(URL_THEN_LEASE, facts)}${siblingListenerClause(facts)}`,
      );
    }
    return reason(
      NoSessionReason.NO_LISTENER,
      `${stallClause(facts)}no browser session connected, and no session of this project has connected to this daemon yet. ${openTheApp(facts)} ` +
        `${
          folderListenerClause(facts) ||
          'Nothing is listening on the ports Reticle scans either, and the usual reason is a dev server that is not running: '
        }start it yourself in the background with the command in ` +
        '`next_action`, tell the human in one line that it is running, then open the app in a ' +
        `browser. ${RETRY}`,
      // The caveat is in the detail rather than omitted because the scan is NARROW: an empty result
      // is not proof of absence. Reported twice, once against a server answering 200 on :7699 and
      // once against one on :5000 under a custom hostname. The common defaults are in the scanned
      // set, which narrows the gap and cannot close it — anything passed to `--port` is invisible.
      `The scan covers ${SCANNED_PORTS}, plus ${PROJECT_PORT_SOURCES}, and nothing else, so it is not proof: a server on any other ` +
        'port is invisible to it. If the app IS running, ask the human for its URL rather than ' +
        // Deliberately NOT offering reticle_lease here, and a test pins that: a lease opens a URL, and
        // if nothing is listening there is nothing at any URL to open. Asking for the real one is the
        // only move that can recover the :7699 case.
        `assuming it is down. The \`next_action\` command is read from this project's own scripts, ` +
        'and says so rather than guessing when there is none. ' +
        `${leaseAdvice(URL_THEN_LEASE, facts)}${siblingListenerClause(facts)}`,
    );
  }

  if (!initialized) {
    return reason(
      NoSessionReason.NO_CONFIG,
      'no browser session connected, and no session of this project has connected to this daemon yet. ' +
        `What was actually checked: there is no \`.reticle.json\` in ${where}, which is the file ` +
        `${INIT_CMD} writes, so the app may carry no Reticle SDK. Check the app's OWN directory: ` +
        `if it has no config, run ${INIT_CMD} ` +
        'there and restart the dev server; if it has one, the app is wired and simply has no page ' +
        `open — ${OPEN_CMD}. ${ZERO_INSTALL} ${RETRY}`,
      'That absence is not proof: the same one is expected in a monorepo whose daemon runs at the ' +
        'root while the app lives in a subdirectory, or in an app wired by the Vite or Babel ' +
        `plugin. ${unattributedListeners(facts)}${searchedClause(facts)}${siblingListenerClause(facts)}`,
    );
  }

  return reason(
    NoSessionReason.SDK_NOT_REACHING_DAEMON,
    `${stallClause(facts)}no browser session connected, and this daemon has never seen one for this project, which is ` +
      `wired for Reticle. ${openTheApp(facts)} If the page IS open and still does not appear, the SDK ` +
      `is not reaching this daemon (on ${String(port)}). ${leaseAdvice(SELF_SERVE, facts)} ${RETRY}`,
    `${unattributedListeners(facts)} ${rankedCauses(facts)}`,
  );
}

/**
 * Pair a branch's verdict with its prose, so neither can be produced without the other.
 *
 * TWO pieces of prose now. `message` is the lead: what is true and what to do about it, in about
 * four sentences. `detail` is the differential behind it -- the port-scan caveat, the ranked causes,
 * the lease offer -- which is the part that was making this five hundred words in one paragraph.
 *
 * Split rather than deleted. Almost every clause in `detail` exists because somebody was sent the
 * wrong way without it, and the reader who needs it is the agent about to spend a drive on a guess.
 * The reader who does not is the person watching `reticle init`, who gets the lead.
 */
function reason(
  code: NoSessionReason,
  message: string,
  detail?: string,
): { reason: NoSessionReason; message: string; detail?: string } {
  return { reason: code, message, ...(undefined === detail ? {} : { detail }) };
}

/**
 * The message alone, for the callers that render it.
 *
 * Kept as the narrow surface it always was: most callers want the sentence, and handing them the
 * pair would spread a telemetry concern across every error path that shows a user this text.
 */
export function diagnoseNoSession(facts: NoSessionFacts): string {
  const { message, detail } = explainNoSession(facts);
  return undefined === detail ? message : `${message} ${detail}`;
}
