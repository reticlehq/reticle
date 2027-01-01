/**
 * "No browser session connected", as something an agent can RUN.
 *
 * The prose diagnosis next door is good and it is prose: the agent has to read four hedged sentences
 * and decide which of them is about its situation. This is the same decision, decided here, as one
 * value plus one literal command — so the branch happens in the daemon, which has the evidence,
 * rather than in the agent, which does not.
 *
 * The rule that outranks helpfulness: never invent a command. If the project has no dev script, this
 * says there is none. A command that does not exist sends the agent chasing a phantom error in its
 * own repo.
 *
 * Pure. The facts arrive from the watch; nothing here touches the disk or the clock.
 */

import {
  NoSessionAction,
  RETICLE_URL_PARAM,
  ReticleEnv,
  ReticleTool,
  redactUrl,
} from '@reticlehq/core';
import { detectNonJsEcosystem, noPackageJsonMessage } from '@reticlehq/init';
import type { ComposeDevServer } from './dev-server/compose-ports.js';
import type { DevCommand } from './dev-server/dev-command.js';
import { claimedSessionOf, LEASE_ID_PREFIX } from './session-successor.js';

/** The executable half of the no-session payload. */
export interface NoSessionNextAction {
  action: NoSessionAction;
  /** The literal command to run. Absent whenever it could not be sourced without guessing. */
  command?: string;
  /** The port this action is about — where the app is, or where the dev script will put it. */
  port?: number;
  /** One sentence: why this is the action, and — when there is no command — why there is none. */
  reason: string;
}

interface NextActionFacts {
  everConnected: boolean;
  initialized: boolean;
  listening: readonly number[];
  /** Scanned ports that serve a page from a process that cannot be tied to this project. */
  otherListeners?: readonly number[];
  /** Ports that processes in this folder listen on. See `NoSessionFacts.folderListeners`. */
  folderListeners?: readonly number[];
  dev: DevCommand | undefined;
  /** The project's Docker Compose file when it publishes a web port (reticle#2409). */
  compose?: ComposeDevServer;
  /**
   * File-existence predicate for the project root, pure for testing.
   * Used to recognize non-JS ecosystems (e.g. Flutter) when no dev script exists.
   */
  exists?: (file: string) => boolean;
  /** Configs found in other workspace directories: positive evidence of a scope mismatch. */
  configsElsewhere?: readonly { directory: string; projectId?: string }[];
  /**
   * The sentence for a live daemon elsewhere that this project's app is actually connected to.
   *
   * Passed rendered rather than as ports, because the rule that produces it lives in the module that
   * owns "which daemon is whose" and this file must stay pure. Absent when there is no split.
   */
  splitBrain?: string;
  /**
   * An app for this project has connected on this port before, from durable state.
   *
   * Outranks `initialized`, which is only ever "is there a `.reticle.json` in the ONE directory this
   * daemon stands in". In a monorepo, or under an editor that starts the MCP server from the user's
   * home, that answer is no for projects that are wired and have connected — and the action handed
   * back was `reticle init`, which is the one action that cannot help and can overwrite the config
   * that works.
   */
  previouslyConnected?: boolean;
  /**
   * A page reached this daemon and was REFUSED on the pairing token, and nothing has connected since.
   *
   * The second clause is load-bearing, and belongs to whoever computes this rather than to the
   * branches that read it: a refusal the daemon merely REMEMBERS says nothing about why nothing is
   * connected right now, and a branch that treats it as current blames the token for a closed tab.
   *
   * Positive evidence, and the only fact here that proves the app is both running and instrumented:
   * nothing dials the bridge but an SDK, so a refused hello means the wiring works and the daemon
   * would not serve it. That happens whenever an IDE registers the MCP server GLOBALLY -- the daemon
   * starts with a cwd of `/` or `$HOME`, finds no `.reticle.json` there, and refuses every page
   * while `doctor` run from the app directory reports the project wired (#685).
   *
   * Without it, `initialized: false` plus a listening port reads as "the app may carry no SDK" and
   * the action handed back is `reticle init` -- over a config that already works, which is the one
   * action that cannot help and can overwrite it.
   */
  authRefused?: boolean;
  /**
   * The bridge refused the last hello for a non-token reason (protocol or wire-contract skew), in
   * the bridge's own `cause — fix` sentence. Current, like `authRefused`: nothing connected since.
   * Every other action below would send the agent to start, open or re-wire an app that is running,
   * instrumented and being turned away.
   */
  helloRefused?: string;
  /**
   * The url the session that went away was on, from the daemon's own tombstone. Positive evidence
   * about where THIS project's app lives, which the port scan is not: the scan is machine-wide, and
   * its one hit is as likely to be another repo's dev server as this one's.
   */
  lastKnownUrl?: string;
  /** Ports that accepted a connection and answered nothing in time: up, not gone. */
  slowListeners?: readonly number[];
  /**
   * Where the departed tab was seen heading, when the SDK reported it fresh (#1256). The
   * next-action reason must agree with the diagnosis: when this is present the tab was not
   * closed, it navigated away.
   */
  departedTo?: string;
  /**
   * The command that wires THIS project for good — `init` in the app's own folder through the
   * project's own runner (see `initCommandIn`). Absent means the generic npx spelling.
   */
  init?: string;
  /**
   * The apps in this project that have a dev script: child folders of a task folder, or the
   * packages of a workspace. Absent or short means there is no choice to hand the agent. See
   * `projectDevApps`.
   */
  childApps?: readonly string[];
}

/** The port a tombstone URL names, when it names one — anything unparseable names no port. */
export function portOfUrl(url: string): number | undefined {
  try {
    const raw = new URL(url).port;
    if ('' === raw) {
      return undefined;
    }
    const port = Number(raw);
    return Number.isSafeInteger(port) && port > 0 ? port : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The departed session's own port no longer answers. Direct evidence, because the scan always
 * covers that port — unlike an empty scan, which proves nothing the moment another project
 * happens to be listening (#1421). A slow listener is up, not gone, and a url with no explicit
 * port was never scanned, so neither counts.
 */
export function departedPortGone(facts: {
  lastKnownUrl?: string;
  listening: readonly number[];
  slowListeners?: readonly number[];
}): boolean {
  const port = facts.lastKnownUrl === undefined ? undefined : portOfUrl(facts.lastKnownUrl);
  return (
    port !== undefined &&
    !facts.listening.includes(port) &&
    !(facts.slowListeners ?? []).includes(port)
  );
}

/**
 * The departed session's url as a human would type it: the params a Reticle launcher stamps on a
 * lease are stripped, because reopening WITH them would adopt the dead lease's identity. Undefined
 * for a url that does not parse, or one with no port to name (a desktop webview's opaque origin).
 */
function reopenableUrl(raw: string | undefined): { url: string; port: number } | undefined {
  if (raw === undefined) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if ('http:' !== url.protocol && 'https:' !== url.protocol) {
    return undefined;
  }
  for (const param of Object.values(RETICLE_URL_PARAM)) {
    url.searchParams.delete(param);
  }
  const port = '' === url.port ? ('https:' === url.protocol ? 443 : 80) : Number(url.port);
  return { url: url.toString(), port };
}

/**
 * Reticle's own commands, the only ones here that cannot be wrong. Spelled through `npx`, like the
 * CLI's own messages: the default MCP registration runs Reticle through `npx` and puts no `reticle`
 * bin on PATH, so a bare `reticle init` fails with "command not found" exactly where it is handed out.
 */
const CLI = 'npx @reticlehq/server';
export const INIT_COMMAND = `${CLI} init`;
/**
 * The consent question for wiring, in one wording for every place that offers `init`: the
 * handshake, the first session call, every next action and the plugin hook. `init` changes the user's files, so the
 * agent asks first. The lease changes nothing, so it needs no question.
 */
export function wiringConsent(init: string = INIT_COMMAND): string {
  return (
    '`init` changes files: it adds a dev-only SDK to package.json and the lockfile, edits the ' +
    'build config and starts the dev server. Ask the user before you wire the app. If they ' +
    `agree, run \`${init}\` in the app's folder. If they decline, do not ask again.`
  );
}

/**
 * The offer for the first session in an unwired web app: check it now with the lease, then ask
 * before `init`. The one text for the plugin's SessionStart hook and the first tool call of each
 * agent connection. The hook cannot import this, so it keeps a copy, and
 * `plugin-init-nudge.test.ts` fails when the two are not the same.
 */
export function firstSessionOffer(init: string = INIT_COMMAND): string {
  return (
    `This web app can be checked now with no install: \`${zeroInstallLease(undefined)}\` opens ` +
    "the running app in Reticle's own browser and changes no file. To keep Reticle wired to this " +
    `app: ${wiringConsent(init)}`
  );
}

const OPEN_COMMAND = `${CLI} open`;
const LOCALHOST = 'http://localhost';

function localhostUrl(port: number): string {
  if (443 === port) {
    return 'https://localhost';
  }
  if (80 === port) {
    return LOCALHOST;
  }
  return `${LOCALHOST}:${String(port)}`;
}

/**
 * What a lease on an app with no SDK can see. The lease supplies the SDK itself (the zero-install
 * reader), so an unwired app still gets a verdict — on what the page does, not on its source.
 */
const ZERO_INSTALL_SEES =
  'the lease supplies the SDK itself: DOM, network, console and routes, but no component state ' +
  'or source file:line until the app is wired';

/** The zero-install call, with the URL only when it can be named without guessing. */
export function zeroInstallLease(url: string | undefined): string {
  // Through reticle_run: reticle_lease is not on the default surface, and reticle_run is on every one (#1547).
  return `reticle_run { tool: "reticle_lease", args: { action: "acquire", url: "${url ?? "<the app's URL>"}" } }`;
}

/** Nothing here says this project was ever wired: no config, no recorded connection, no session. */
function neverWired(facts: NextActionFacts): boolean {
  return !facts.initialized && true !== facts.previouslyConnected && !facts.everConnected;
}

/**
 * The start advice's first claim when no port is this project's. A scan that heard a page it could
 * not tie to this project says so, because "nothing is listening" is then false.
 */
function notThisProject(
  others: readonly number[] | undefined,
  folder: readonly number[] = [],
): string {
  // First: the folder is nearer to this app than a machine-wide scan. It is still no URL to hand
  // over, because agent tools listen in this folder too (reticle#1543).
  if (0 < folder.length) {
    const ports = folder.map((port) => `:${String(port)}`).join(', ');
    return (
      `processes in this folder listen on ${ports}, and Reticle cannot tell if one is this app, ` +
      'because agent tools listen here too — if one of them IS this app, open it instead of ' +
      'starting a second one, '
    );
  }
  if (others === undefined || 0 === others.length) {
    return 'nothing is listening on the ports Reticle scans, so the app is probably not running — ';
  }
  const named = others.map((port) => `:${String(port)}`).join(', ');
  return (
    `${named} serves a page, but its process does not run in this project's folder, so this app ` +
    `is probably not running — if one of them IS this app, open it instead of starting a second one, `
  );
}

export function nextActionFor(facts: NextActionFacts): NoSessionNextAction {
  // FIRST, above every other cause, because it is the only one supported by positive evidence about
  // a daemon rather than by an absence. This project's own connection record names a live daemon
  // that is not this one, which means the app is up and instrumented and the agent is simply looking
  // at the wrong process. Every branch below would send it to fix something that is not broken —
  // start a dev server that is running, open a page that is open, or re-run `init` over a config
  // that works — and the agent has no way to suspect the real cause from here.
  const splitBrain = facts.splitBrain;
  if (splitBrain !== undefined) {
    return { action: NoSessionAction.DAEMON_SPLIT, reason: splitBrain };
  }

  if (facts.helloRefused !== undefined) {
    return {
      action: NoSessionAction.OPEN_APP,
      reason:
        `a page dialled this daemon and was refused (${facts.helloRefused}); do that, then reload ` +
        'the page — the SDK does not retry after a refusal.',
    };
  }

  // `authRefused` is checked here and not only further down, because this branch short-circuits.
  //
  // Both refusal branches below were already written and already right, and neither could be
  // reached once a session had ever connected: `everConnected` is a LIFETIME fact and won. The
  // payload then disagreed with itself — the message said the daemon had refused a page on its
  // token while the next action beside it said the tab had been closed and offered to reopen it,
  // which reopens a page that will be refused again. Measured on a token rotation: `status` said
  // "reopen the tab" while the daemon's own log said `authentication failed: wrong pairing token`.
  //
  // This is only correct because `authRefused` means "refused, and nothing has connected since"
  // (`connectedSinceLastClosure` in the manager). Read as the weaker "a refusal was recorded at
  // some point", the flip trades this bug for its mirror image and blames the token for a tab the
  // human closed. The ordering belongs to the fact; what this branch does with it is then obvious.
  // A departed session whose port is ALSO gone is the one shape where "reopen that" points at a
  // dead socket and forbids the restart that fixes it (#1421). Keyed on that port itself, not on
  // an empty scan: another project listening elsewhere says nothing about this one.
  const departedPortIsGone =
    facts.everConnected && true !== facts.authRefused && departedPortGone(facts);
  if (facts.everConnected && true !== facts.authRefused && !departedPortIsGone) {
    const listening = facts.listening;
    const only = 1 === listening.length ? listening[0] : undefined;
    // The departed session's own url first: it is where this project's app demonstrably was, while
    // a lone port from the scan may belong to anybody.
    const known = reopenableUrl(facts.lastKnownUrl);
    // The port the project's own compose file or dev script pins ranks next: it is this project's
    // claim about where the app lives, while the scan is machine-wide. When nothing listens on the
    // pinned port, the lone listener is another project's server, so it must not become the command
    // (#1687, #2409).
    const compose = facts.compose;
    const pinnedPort = known === undefined ? (compose?.port ?? facts.dev?.port) : undefined;
    if (pinnedPort !== undefined && !listening.includes(pinnedPort)) {
      if (compose !== undefined && pinnedPort === compose.port) {
        const url = localhostUrl(compose.port);
        return {
          action: NoSessionAction.REOPEN_APP,
          reason:
            'a session was connected to this daemon earlier, so the wiring is correct — but ' +
            `\`${compose.file}\` publishes ${url} and nothing listens on that port. A page on ` +
            `another port is not this project. Start it with \`${compose.command}\`, then reopen ` +
            'the app.',
        };
      }
      return {
        action: NoSessionAction.REOPEN_APP,
        reason:
          'a session was connected to this daemon earlier, so the wiring is correct — but the ' +
          `dev server is not running: this project's dev script pins :${String(pinnedPort)} and ` +
          'nothing listens on that port. A page on another port is not this project. Start the ' +
          'dev server, then reopen the app.',
      };
    }
    const fallback = pinnedPort ?? only;
    const bound =
      known !== undefined
        ? ` It was last on ${known.url}; reopen that — do not start a second stack.`
        : 0 === listening.length
          ? ''
          : fallback === undefined
            ? ` Something is serving a page on ${listening.map((p) => `:${String(p)}`).join(', ')}; it may not be this app — open the URL the human names rather than starting a second stack.`
            : ` Something is serving a page on :${String(fallback)}; it may not be this app — just open ${LOCALHOST}:${String(fallback)} rather than starting a second stack.`;
    const target =
      known !== undefined
        ? { command: `${OPEN_COMMAND} ${known.url}`, port: known.port }
        : fallback === undefined
          ? {}
          : { command: `${OPEN_COMMAND} ${LOCALHOST}:${String(fallback)}`, port: fallback };
    // Where the tab was seen heading, when the SDK reported it fresh — the next action must
    // tell the same story as the diagnosis (#1256).
    const departedTo = facts.departedTo;
    return {
      action: NoSessionAction.REOPEN_APP,
      ...target,
      reason:
        'a session was connected to this daemon earlier, so the wiring is correct — ' +
        // Agrees with the diagnosis: when the SDK saw the page leave, "the tab was closed" is
        // the wrong story. Redacted like the diagnosis — this reason is agent-facing too.
        (departedTo === undefined || '' === departedTo
          ? 'the tab was closed, reloaded, or the lease aged out. '
          : `the page navigated away to ${redactUrl(departedTo)}. `) +
        'Reopen the app, or take one you own with ' +
        'reticle_run { tool: "reticle_lease", args: { action: "acquire", url } }.' +
        bound,
    };
  }

  const configsElsewhere = facts.configsElsewhere ?? [];
  if (!facts.initialized && configsElsewhere.length > 0) {
    const named = configsElsewhere
      .map((config) =>
        config.projectId === undefined
          ? config.directory
          : `${config.directory} ('${config.projectId}')`,
      )
      .join(', ');
    const projectIds = configsElsewhere.flatMap((config) =>
      config.projectId === undefined ? [] : [config.projectId],
    );
    const leaseAlternative =
      0 === projectIds.length
        ? ''
        : ' Alternatively, acquire the app URL explicitly with reticle_run { tool: "reticle_lease", ' +
          'args: { action: "acquire", url, projectId } } using the matching projectId above.';
    return {
      action: NoSessionAction.OPEN_APP,
      reason:
        `a \`.reticle.json\` is in another folder than this daemon's: ${named}. This is a ` +
        "scope problem, not an install problem. Restart the daemon from the app's directory (or " +
        `point it there), then open the app.${leaseAlternative}`,
    };
  }

  // A current pairing-token refusal is positive evidence that the app is running and instrumented.
  // It must outrank an empty port scan, which only says the app is outside this daemon's scan set.
  const ports = facts.listening.join(', ');
  const only = 1 === facts.listening.length ? facts.listening[0] : undefined;
  const where = '' === ports ? 'on a port this daemon did not scan' : `${ports} listening`;

  // A refusal against a project that IS initialised here. The daemon has the config, so this is not
  // a scope problem — the page reached the right daemon and presented a credential it would not
  // accept. The usual cause is a dev server that shares no filesystem with the daemon (Docker, a
  // devcontainer, WSL): the build plugin reads-or-mints the pairing token from `$HOME/.reticle`,
  // which over there is a different file, so it mints its own and every page is refused. The daemon
  // holds every fact needed to say so, which is why the reason below says it rather than repeating
  // `authentication failed`.
  if (true === facts.initialized && true === facts.authRefused) {
    return {
      action: NoSessionAction.OPEN_APP,
      ...(only === undefined ? {} : { port: only }),
      reason:
        `a page dialled this daemon and was refused on the pairing token (${where}), so ` +
        'the app IS running and instrumented and this project IS wired — the page simply presented ' +
        'a token this daemon does not own. The usual cause is a dev server that does not share a ' +
        'filesystem with the daemon (Docker, a devcontainer, WSL): the build plugin reads the token ' +
        'from `$HOME/.reticle/pairing-token`, which over there is a different file, so it mints its ' +
        "own. Point the plugin at the daemon's copy — mount `~/.reticle/pairing-token` into the " +
        `container read-only and set \`${ReticleEnv.PAIRING_TOKEN_DIR}\` to the directory holding ` +
        'it — then ' +
        'restart the dev server, because the token is inlined when Vite resolves its config and ' +
        'kept in the prebundled module. Reloading the page serves that same token, whether the ' +
        'dev server is on this machine or in a container.',
    };
  }

  // A refused dial outranks the absence of a local config, for the same reason `previouslyConnected`
  // does: it is positive evidence about the app, and `initialized` only ever answers "is there a
  // `.reticle.json` in the ONE directory this daemon stands in". A globally-registered daemon stands
  // in `/` or `$HOME`, so that answer is no for every project it serves -- and every page it turns
  // away is proof that the project it turned away is wired.
  if (!facts.initialized && true === facts.authRefused) {
    return {
      action: NoSessionAction.OPEN_APP,
      ...(only === undefined ? {} : { port: only }),
      reason:
        `a page dialled this daemon and was refused on the pairing token, so the app IS running ` +
        `and instrumented (${where}) — this is a SCOPE problem, not an install problem. ` +
        'This daemon was started outside the project (an IDE that registers the MCP server ' +
        'globally starts it in `/` or your home directory), so it has no `.reticle.json` to match ' +
        'the page against. Do NOT run `reticle init`: the config it would write is already correct ' +
        'somewhere else. Take a context you own instead with reticle_run { tool: "reticle_lease", ' +
        'args: { action: "acquire", url, projectId } }, or restart the daemon from the app\'s own directory.',
    };
  }

  // A wired project whose only port accepted a connection and answered nothing yet: a dev server
  // compiling its first route. It is up, so a start command would start a second one.
  const compiling = facts.slowListeners?.[0];
  if (true === facts.initialized && 0 === facts.listening.length && compiling !== undefined) {
    return {
      action: NoSessionAction.OPEN_APP,
      command: `${OPEN_COMMAND} ${LOCALHOST}:${String(compiling)}`,
      port: compiling,
      reason:
        `port ${String(compiling)} accepted a connection but did not answer in time, which is a dev ` +
        'server compiling its first route. The app IS running. Do not start a second dev server. ' +
        'Wait for the compile to finish, then open it.',
    };
  }

  if (0 === facts.listening.length || departedPortIsGone) {
    const dev = facts.dev;
    const compose = facts.compose;
    // The start advice below follows a departed session whose port is gone. Name it, so the restart
    // does not read as if nothing had ever run here (#1421).
    const stopped = departedPortIsGone ? reopenableUrl(facts.lastKnownUrl) : undefined;
    const stoppedNote =
      stopped === undefined
        ? ''
        : ` The session that was on ${redactUrl(stopped.url)} is gone and nothing listens there now.`;
    const folder = facts.folderListeners ?? [];
    const composeOtherListening =
      compose !== undefined && (facts.otherListeners ?? []).includes(compose.port);
    let notRunning: string;
    if (departedPortIsGone && 0 === folder.length) {
      notRunning =
        "nothing answers on the port this project's app was last on, so the app is probably not running — ";
    } else if (compose !== undefined && composeOtherListening) {
      notRunning = `:${String(compose.port)} serves a page outside this folder's process tree — `;
    } else {
      notRunning = notThisProject(facts.otherListeners, folder);
    }
    if (compose !== undefined) {
      const url = localhostUrl(compose.port);
      return {
        action: NoSessionAction.START_DEV_SERVER,
        command: compose.command,
        port: compose.port,
        reason:
          notRunning +
          `\`${compose.file}\` publishes ${url}. Open ${url} if the container is already up. ` +
          `Otherwise run \`${compose.command}\` in the background, tell the human it is running, ` +
          'then call reticle_session { action: "list" } again.' +
          stoppedNote +
          (neverWired(facts)
            ? ` Once it is up, ${zeroInstallLease(url)} ` +
              `gets a verdict with nothing installed (${ZERO_INSTALL_SEES}); ` +
              `To wire it for good: ${wiringConsent(facts.init ?? INIT_COMMAND)} Then restart the dev server and reload.`
            : ''),
      };
    }
    if (dev === undefined) {
      const childApps = facts.childApps ?? [];
      if (1 < childApps.length) {
        return {
          action: NoSessionAction.START_DEV_SERVER,
          reason:
            notRunning +
            `but ${childApps.length} apps in this project have a dev script: ` +
            `${childApps.join(', ')}. Reticle cannot tell which one you mean, so ` +
            'there is no command to hand you. Pick one, then run Reticle from that folder or ask ' +
            'the human which app to start.' +
            stoppedNote,
        };
      }
      if (facts.exists !== undefined && !facts.exists('package.json')) {
        const ecosystem = detectNonJsEcosystem(facts.exists);
        if (ecosystem !== undefined) {
          return {
            action: NoSessionAction.START_DEV_SERVER,
            reason:
              'Flutter' === ecosystem
                ? noPackageJsonMessage(facts.exists)
                : `This looks like a ${ecosystem} project, with no package.json in this directory. ` +
                  'There is no dev command to hand you. Ask the human how the app starts and which ' +
                  'URL it serves. If the web app has its own package.json in another directory, ' +
                  'run Reticle from that app directory instead.',
          };
        }
      }
      return {
        action: NoSessionAction.START_DEV_SERVER,
        reason:
          notRunning +
          'but this project declares no dev script (no `dev`, `develop` or `start` in its ' +
          'package.json), so there is no command to hand you. Ask the human how their app is ' +
          'started, and for the URL it serves on.' +
          stoppedNote,
      };
    }
    // The app can live one directory down; the command has to be runnable from where the daemon
    // stands, so it carries its own `cd` (reticle#1368).
    const inApp = dev.directory === undefined ? '' : `cd ${dev.directory} && `;
    return {
      action: NoSessionAction.START_DEV_SERVER,
      command: `${inApp}${dev.command}`,
      ...(dev.port === undefined ? {} : { port: dev.port }),
      // "Probably", to match the branch above it and the paragraph beside it.
      //
      // The same fact was stated at two confidence levels by one function: no dev script said the
      // app was "probably not running", and THIS branch — the one that hands over a command to run
      // — asserted it flatly. That is the branch where being wrong costs something, because the
      // agent then starts a SECOND dev server on a second port, which the guard below calls the
      // exact confusion this probe exists to prevent.
      //
      // It also contradicted its own payload: the prose beside it says the scan is narrow, that a
      // server on any other port is invisible to it, and that a running app should be checked for
      // rather than assumed away. Measured on a machine with three dev servers up on ports the scan
      // does not cover, it reported the app was not running.
      reason:
        notRunning +
        'though that scan is narrow, so if it IS up on another port, ask for its URL instead of ' +
        `starting a second one. This is the project's own ` +
        (undefined === dev.script ? 'launcher' : `\`${dev.script}\` script`) +
        (dev.directory === undefined ? '' : `, in \`${dev.directory}\``) +
        ` — run it in the ` +
        'background, tell the human it is running, then call reticle_session { action: "list" } again.' +
        stoppedNote +
        (neverWired(facts)
          ? ` Once it is up, ${zeroInstallLease(dev.port === undefined ? undefined : `${LOCALHOST}:${String(dev.port)}`)} ` +
            `gets a verdict with nothing installed (${ZERO_INSTALL_SEES}); ` +
            `To wire it for good: ${wiringConsent(facts.init ?? INIT_COMMAND)} Then restart the dev server and reload.`
          : ''),
    };
  }

  // Something IS up. Whatever else is true, do NOT hand back a start command: a second dev server on
  // a second port is the exact confusion the probe exists to prevent.
  if (!facts.initialized && true !== facts.previouslyConnected) {
    // The port the project's own compose file or dev script pins outranks a lone listener: the scan
    // is machine-wide.
    const compose = facts.compose;
    const pinned = compose?.port ?? facts.dev?.port;
    const target = pinned !== undefined && facts.listening.includes(pinned) ? pinned : only;
    const composeNote =
      compose === undefined
        ? ''
        : ` \`${compose.file}\` publishes ${localhostUrl(compose.port)} (\`${compose.command}\`).`;
    return {
      action: NoSessionAction.RUN_INIT,
      command: facts.init ?? INIT_COMMAND,
      ...(target === undefined ? {} : { port: target }),
      reason:
        `something is listening (${ports}) but no \`.reticle.json\` was found, so the app may ` +
        `carry no Reticle SDK.${composeNote} For a verdict NOW with nothing installed: ` +
        `${zeroInstallLease(target === undefined ? undefined : localhostUrl(target))} — ` +
        `${ZERO_INSTALL_SEES}. To wire it for good: ${wiringConsent(facts.init ?? INIT_COMMAND)} ` +
        "The app's folder is not always where this daemon stands. Then restart the dev server and " +
        'reload the page.',
    };
  }

  // The port the project's own compose file or dev script pins outranks the scan, which is
  // machine-wide (#1687, #2409): with `next dev -p 3001` and nothing on :3001, a lone :8080 belongs
  // to another project, and naming it opened the wrong app. A pinned port that is not listening is
  // also positive evidence that the app is not running, so no URL may be offered at all.
  const compose = facts.compose;
  const pinnedPort = compose?.port ?? facts.dev?.port;
  if (pinnedPort !== undefined && !facts.listening.includes(pinnedPort)) {
    if (compose !== undefined && pinnedPort === compose.port) {
      const url = localhostUrl(compose.port);
      return {
        action: NoSessionAction.OPEN_APP,
        reason:
          `this project is wired and \`${compose.file}\` publishes ${url}, but nothing listens ` +
          `on that port. ${ports} ${1 === facts.listening.length ? 'is' : 'are'} listening, and ` +
          'no listener can be attributed to this project, so there is no URL to open. Start it ' +
          `with \`${compose.command}\`, then call reticle_session { action: "list" } again.`,
      };
    }
    return {
      action: NoSessionAction.OPEN_APP,
      reason:
        `this project is wired and its dev script pins :${String(pinnedPort)}, but nothing listens ` +
        `on that port, so the dev server is not running. ${ports} ` +
        `${1 === facts.listening.length ? 'is' : 'are'} listening, and no listener can be ` +
        'attributed to this project, so there is no URL to open. Start the dev server, then call ' +
        'reticle_session { action: "list" } again.',
    };
  }
  const target = pinnedPort ?? only;
  if (target === undefined) {
    return {
      action: NoSessionAction.OPEN_APP,
      reason:
        `this project is wired and no page is open. Several ports are listening (${ports}) and ` +
        'none of them can be attributed to this project, so open the one the human names: ' +
        `\`${OPEN_COMMAND} <url>\`.`,
    };
  }
  // Two causes sit under this branch and only one of them is fixed by opening a page.
  //
  // The prose diagnosis next door already ranks them and puts the stale bundle first: `init` writes
  // the plugin into a config the RUNNING dev server has already read, so the served bundle carries
  // no SDK and reloading it cannot ever produce a session. This function — the half an agent
  // actually executes — used to say only "open the app", which is the answer to the OTHER cause.
  // An agent that follows it opens a bundle with no Reticle in it, sees no session, and has been
  // given no reason to suspect the one thing that would have worked.
  //
  // Named only while nothing has EVER connected. Once a session has been here the wiring is proven
  // and sending an agent to restart a working dev server is a wild goose chase.
  const neverConnected = true !== facts.previouslyConnected;
  return {
    action: NoSessionAction.OPEN_APP,
    command: `${OPEN_COMMAND} ${LOCALHOST}:${String(target)}`,
    port: target,
    reason: neverConnected
      ? 'this project is wired and something is listening on that port (it may not be this app), but no app has ever connected to ' +
        'this daemon — Reticle only ever sees a page a browser has LOADED, and nothing has loaded ' +
        'one. If opening it does not produce a session, the dev server is older than the Reticle ' +
        'plugin and its bundle carries no SDK: restart the dev server (do not rely on HMR) and ' +
        'load the page again.'
      : 'this project is wired and something is listening on that port (it may not be this app) — Reticle only ever sees a page a ' +
        'browser has LOADED, and nothing has loaded one.',
  };
}

/** The same action as one sentence, for the prose message the human reads. */
export function renderNextAction(next: NoSessionNextAction): string {
  const command = next.command;
  // `init` changes the user's files, so its line repeats the consent in the reason, not an order.
  return command === undefined || NoSessionAction.RUN_INIT === next.action
    ? `NEXT ACTION: ${next.reason}`
    : `NEXT ACTION: run \`${command}\` — ${next.reason}`;
}

const LeaseAction = { ACQUIRE: 'acquire' } as const;

/**
 * One sentence for a call on a lease that has ended, so every path that finds one says the same.
 * `reticle_navigate` waited for an ended lease's SDK and then said "the lease is kept", while the
 * screenshot in the same answer said the lease had ended (#2482).
 */
export function leaseEndedReason(sessionId: string): string {
  return `Lease '${sessionId}' has ended (it expired or was released); lease a new tab to go on.`;
}

/**
 * One sentence for a lease that is still open while its page has no reader: a form answered with
 * JSON, a file, or a page that blocks scripts. It is not ended, so the caller keeps the tab.
 */
export function leaseOpenNoReaderReason(sessionId: string, pageUrl: string): string {
  return (
    `Lease '${sessionId}' is still open on ${pageUrl}, but that page has no Reticle reader: it can ` +
    'be data or a file, not a web page. Navigate the lease back to a web page to go on.'
  );
}

/** The ended-lease sentence, and the call that leases a new tab. */
export function leaseEndedRefusal(sessionId: string): string {
  return (
    `${leaseEndedReason(sessionId)} ` +
    `Call ${ReticleTool.LEASE} { action: "${LeaseAction.ACQUIRE}" } for a new one.`
  );
}

/** What `unknownSessionMessage` needs to know at the moment it refuses. */
export interface UnknownSessionFacts {
  readonly sessionId: string;
  /** Every connected session. */
  readonly live: readonly { readonly id: string; readonly url: string }[];
  /** Where the last session was, when none is connected. */
  readonly lastKnownUrl?: string | undefined;
  /** The page of the lease with this id, when it is still open. */
  readonly leasePage?: string | undefined;
}

/**
 * A dead `sessionId`, answered with what the caller needs to recover, not with an errand.
 *
 * Reported from telemetry: one agent called `reticle_navigate` again and again against an id that
 * was no longer connected. The refusal said only `no connected session with id 'x'`, and the hint
 * told it to list the sessions and retry: two round trips to learn what the refusal knows.
 * So: name the live ids inline, and when there are none say that instead. A lease that is still
 * open says so, with its page, so the caller keeps the tab.
 */
export function unknownSessionMessage(facts: UnknownSessionFacts): string {
  const { sessionId, live } = facts;
  if (facts.leasePage !== undefined) {
    return `no connected session with id '${sessionId}'. ${leaseOpenNoReaderReason(sessionId, facts.leasePage)}`;
  }
  if (0 === live.length) {
    const where = undefined === facts.lastKnownUrl ? '' : ` Last seen on ${facts.lastKnownUrl}.`;
    return (
      `no connected session with id '${sessionId}', and no sessions are connected at all — so ` +
      'there is no other id to retry with.' +
      where +
      ` The app is not dialling this daemon; call ${ReticleTool.SESSION} { action: "list" } ` +
      'for the diagnosis rather than retrying this call.'
    );
  }
  // A leased tab belongs to whoever holds the lease: naming it, and the page it is on, told one
  // agent what every other agent on this daemon was doing. Only the app's own tabs are offered.
  const own = live.filter((s) => claimedSessionOf(s.url) === undefined);
  const ended = sessionId.startsWith(LEASE_ID_PREFIX) ? ` ${leaseEndedReason(sessionId)}` : '';
  if (0 === own.length) {
    return (
      `no connected session with id '${sessionId}'.${ended} ` +
      'Omit sessionId to let Reticle scope to your project, or lease a tab of your own.'
    );
  }
  const named = own.map((s) => `'${s.id}' (${s.url})`).join(', ');
  return (
    `no connected session with id '${sessionId}'.${ended} Your app's tabs: ${named}. ` +
    'Retry with one of those, or omit sessionId entirely and let Reticle scope to your project.'
  );
}
