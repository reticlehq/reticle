/**
 * Does this peer speak our contract? The daemon is the only thing that asks.
 *
 * Reticle is three separately-installed pieces — the SDK in the page, this daemon, and the MCP
 * server the agent spawns — upgraded independently and therefore drifting constantly. Each pair
 * fails the same silent way: `protocolVersion` still matches, the connection succeeds, and only
 * BEHAVIOUR disagrees — a bare `-32000`, with nothing on either side naming a version.
 *
 * Two decisions shape this file.
 *
 * The daemon is the SINGLE judge. Every piece announces itself at a connect it already makes — the
 * SDK in HELLO, the CLI and the MCP server over /status — and comparing happens here, once. Three
 * independent pairwise checks would be three copies to keep in step and three separate complaints
 * about one upgrade; a table in one place can say what is actually true: which pieces disagree, and
 * which one is behind.
 *
 * The signal is the CONTRACT FINGERPRINT, not the version. Version equality is wrong in both
 * directions: it fires on a patch release where nothing on the wire changed — so every release
 * makes every un-upgraded app cry wolf, and the warning becomes noise — and it cannot fire at all for two
 * different BUILDS of one version number, which is exactly what a stale daemon and a cached npx
 * install are. The fingerprint is derived from core's wire vocabulary, so it moves when a name on
 * the wire changes and stays put when internals do. Versions still ride along, because they are what
 * a human acts on.
 */

import { RETIRED_WIRE_NAMES } from '@reticlehq/core';
import { SERVER_VERSION } from './identity/server-version.js';
import { resolveSdkFix } from './sdk-fix.js';

/** Which pair disagreed. Named so the nudge can report each independently. */
export const SkewPair = {
  /** The SDK in the page vs this daemon. */
  SDK: 'sdk',
  /** Another Reticle process — a CLI, or the MCP server an agent spawned — vs this daemon. */
  DAEMON: 'daemon',
  /**
   * The SDK in the page is a minor or more behind, on the same contract: compatible, so it is news
   * and not a cause. Its own pair so it never displaces an untold real skew, and never stands in for
   * the advice on an error it did not cause (see takeVersionSkewOnto).
   */
  SDK_BEHIND: 'sdk_behind',
} as const;
export type SkewPair = (typeof SkewPair)[keyof typeof SkewPair];

/** What a piece says about itself when it connects. */
export interface PeerIdentity {
  /** Human-readable subject for the message: "the page", "the daemon on this port". */
  what: string;
  /** Package version, when the peer supplied one. Undefined on a hand-wired connect. */
  version: string | undefined;
  /** Contract fingerprint. Undefined means the peer predates the field — itself evidence of age. */
  contract: string | undefined;
  /**
   * The vocabulary this peer actually speaks, when it says so.
   *
   * Present, this is compared name by name: a peer declaring a subset is compatible. Absent, the
   * fingerprint is all there is and the comparison stays a fingerprint match, which is what an
   * SDK that predates `contractParts` relies on.
   */
  contractParts?: ContractParts | undefined;
  /** What the human runs to bring this piece into line. */
  fix: string;
}

/** The names one side of a connection speaks. */
export interface ContractParts {
  readonly commands: readonly string[];
  readonly events: readonly string[];
  readonly actions: readonly string[];
}

/** Everything a build knows about itself. */
interface SelfIdentity {
  version: string;
  contract: string;
  contractParts?: ContractParts | undefined;
}

/**
 * Names the peer speaks that we have never heard of.
 *
 * This is the whole structural comparison, and the asymmetry is deliberate. A peer speaking FEWER
 * names than us is implementing part of the contract, which is the correct thing for anything that
 * is not a browser to do -- there is no touch equivalent of a console error. A peer speaking a name
 * we do not know was built against a contract this daemon does not have, and that is a genuine
 * mismatch: one of us is stale, and tools will behave in ways neither side reports.
 *
 * A name we RETIRED is not unknown: an older peer still lists it, and we never send it (#1343).
 */
function namesWeDoNotKnow(peer: ContractParts, self: ContractParts): string[] {
  const unknown = [
    ...peer.commands.filter((name) => !self.commands.includes(name)),
    ...peer.events.filter((name) => !self.events.includes(name)),
    ...peer.actions.filter((name) => !self.actions.includes(name)),
  ].filter((name) => !RETIRED_WIRE_NAMES.includes(name));
  return [...new Set(unknown)].sort();
}

/** The one line that converges every piece, after the detailed fix. Not said for one version. */
export const SKEW_CONVERGE =
  "To put every piece on one version, update the CLI and the app SDK (`reticle update` in the app's " +
  'folder does both), then restart the MCP host.';

/** Stable opening shared with the MCP error classifier. */
export const VERSION_SKEW_OPENING = 'version skew:';

/** The fix for two builds of one version. */
const SAME_VERSION_FIX =
  'Both say the same version, so one of them is an older build of it: run `reticle serve --restart`, then ' +
  'reload the page so it loads the SDK the dev server serves now.';

function versionPhrase(peer: PeerIdentity, self: SelfIdentity): string {
  return peer.version === undefined
    ? `${peer.what} is on an unknown version; this daemon is ${self.version}`
    : `${peer.what} is ${peer.version}; this daemon is ${self.version}`;
}

/**
 * The one sentence to tell the agent, or undefined when the pair agrees.
 *
 * Silent when the fingerprints MATCH, whatever the versions say — that is the point: a patch bump
 * that changed no wire name is not skew, and warning about it is how a real warning gets ignored.
 *
 * When BOTH sides say which names they speak, the comparison is structural instead: a peer that
 * declares a subset of what we know is compatible and silent, however different the fingerprints
 * are. That is the only relationship a third-party implementation will ever have with us, and under
 * a hash comparison it was reported as skewed on every call, forever, with a fix that would not have
 * fixed anything.
 *
 * A peer with no fingerprint is treated as skewed ONLY when its version also differs from ours: the
 * field is absent exactly on builds that predate it, so "no fingerprint AND a different version" is
 * a build provably older than this daemon. With neither signal there is nothing to go on, and
 * inventing a warning would be as dishonest as staying silent about a real one.
 */
export function describeSkew(given: PeerIdentity, self: SelfIdentity): string | undefined {
  if (given.contract !== undefined && given.contract === self.contract) {
    return undefined;
  }
  // One version, two builds (a daemon running code older than its install, a cached page bundle):
  // installing that version again changes nothing, so the fix is the restart and the reload.
  const peer = given.version === self.version ? { ...given, fix: SAME_VERSION_FIX } : given;
  const converge = given.version === self.version ? '' : ` ${SKEW_CONVERGE}`;

  // Both sides said which names they speak, so compare the names rather than a hash over them.
  if (peer.contractParts !== undefined && self.contractParts !== undefined) {
    const unknown = namesWeDoNotKnow(peer.contractParts, self.contractParts);
    if (0 === unknown.length) {
      return undefined;
    }
    // Direction comes from the versions when both are known. An older peer naming something we do
    // not know has a name we removed without retiring it, not a newer contract.
    const order = compareVersions(peer.version, self.version);
    const why =
      order !== undefined && order < 0
        ? 'though it is the older of the two — so this daemon dropped a name it still uses'
        : 'so it was built against a newer contract than this one';
    return (
      `${VERSION_SKEW_OPENING} ${versionPhrase(peer, self)}, and ${peer.what} speaks names this daemon does ` +
      `not know (${unknown.join(', ')}) — ${why}. ` +
      `Tools will behave in ways neither side reports. ${peer.fix}${converge}`
    );
  }
  if (peer.contract === undefined) {
    if (peer.version === undefined || peer.version === self.version) {
      return undefined;
    }
    return (
      `${VERSION_SKEW_OPENING} ${versionPhrase(peer, self)}, and it is too old to report which wire contract ` +
      `it speaks. They connect anyway and then disagree about behaviour, which usually surfaces as ` +
      `a bare -32000 with nothing naming a version. ${peer.fix}${converge}`
    );
  }
  /*
   * A fingerprint alone cannot tell an ADDITION from a RENAME, so this sentence must not claim it can.
   *
   * It used to end "so this is a real mismatch, not a harmless patch difference. Tools will behave in
   * ways neither side reports." Both halves are assertions the evidence does not support: the hash is
   * a hash. `CONTRACT_PARTS` exists so the branch above can say something stronger when the peer is
   * new enough to list what it speaks — and a peer that reaches HERE is, by definition, one that
   * predates that list.
   *
   * Which is exactly the 2.x page meeting a 3.x daemon. This release added `scroll`, `tap` and `zoom`
   * to the actions, and nothing else the page needs; every upgrading user with a pinned SDK would
   * have been told their tools were misbehaving, about a change that breaks nothing.
   */
  return (
    `${VERSION_SKEW_OPENING} ${versionPhrase(peer, self)}, and they were built against different wire ` +
    `contracts (${peer.contract} vs ${self.contract}). ${peer.what} is too old to say WHICH names ` +
    `it speaks, so this cannot tell an added name — which breaks nothing — from a renamed one, ` +
    `which breaks the call that uses it. Update it and the question goes away. ${peer.fix}${converge}`
  );
}

/**
 * The fix line for a page whose SDK disagrees with this daemon, with no project to read.
 *
 * Names the framework-neutral sensor and plain npm, because those are the answers that are never
 * actively wrong. When a project directory IS available, `resolveSdkFix` / `sdkFixForDirectory`
 * in sdk-fix.ts read the real packages and package manager — this used to hardcode
 * `@reticlehq/react` and told Vue projects to install a React package (#618).
 */
export function sdkFix(daemonVersion: string): string {
  return resolveSdkFix(daemonVersion);
}

/**
 * Compare two of our own version strings. Numeric dotted compare, prerelease tags ignored: both
 * sides are Reticle package versions, so this never sees a range or build metadata. Undefined when
 * either side does not parse, so the caller can decline to guess a direction.
 */
export function compareVersions(a: string | undefined, b: string): number | undefined {
  const parts = (v: string): number[] | undefined => {
    const head = v.split('-')[0];
    if (head === undefined) {
      return undefined;
    }
    const nums = head.split('.').map((n) => parseInt(n, 10));
    return nums.some(isNaN) ? undefined : nums;
  };
  if (a === undefined) {
    return undefined;
  }
  const left = parts(a);
  const right = parts(b);
  if (left === undefined || right === undefined) {
    return undefined;
  }
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (0 !== diff) {
      return diff;
    }
  }
  return 0;
}

/** True when the page SDK is a minor release or more behind the daemon. A patch is not behind. */
export function sdkIsBehind(sdk: string | undefined, daemon: string): boolean {
  const minorOf = (v: string): string => v.split('-')[0]?.split('.').slice(0, 2).join('.') ?? v;
  if (sdk === undefined) {
    return false;
  }
  const order = compareVersions(minorOf(sdk), minorOf(daemon));
  return order !== undefined && order < 0;
}

/** What to run so the page picks up the daemon's SDK. */
const UPDATE_THE_SDK = "Run `reticle update` in the app's folder, then restart its dev server.";

/** The same fact for the person looking at the page, on its overlay. */
export const SDK_BEHIND_NARRATION = (sdk: string, daemon: string): string =>
  `This app runs Reticle SDK ${sdk}, older than Reticle ${daemon}. ${UPDATE_THE_SDK}`;

/**
 * The sentence for a screenshot the page cannot draw because its SDK is behind this daemon.
 *
 * `render` is one of the things a behind page does not have. The refusal from the page names the
 * missing command and nothing else; this is the same update the overlay already shows.
 */
export function sdkBehindNote(sdk: string | undefined): string | undefined {
  return describeSdkBehind(sdk, SERVER_VERSION, () => UPDATE_THE_SDK);
}

/**
 * A page whose SDK is a minor release or more behind this daemon.
 *
 * `describeSkew` is silent here on purpose: the contract matches, so the page connects and every
 * verdict is sound. But whatever shipped since is not in the page, the overlay included, and from
 * the field that looked exactly like a broken release: the CLI reported the new version while the
 * page showed an overlay without the newer controls, and nothing anywhere said which SDK it was
 * running. Patch releases stay silent for the cry-wolf reason in the header. `fix` is a thunk
 * because reading the project's manifest is only worth it when the page IS behind.
 */
export function describeSdkBehind(
  sdk: string | undefined,
  daemon: string,
  fix: () => string,
): string | undefined {
  if (sdk === undefined || !sdkIsBehind(sdk, daemon)) {
    return undefined;
  }
  return (
    `This page runs Reticle SDK ${sdk}, older than Reticle ${daemon}. It connects and verifies, ` +
    `but everything added since is missing from the page, the overlay's newer controls included. ` +
    fix()
  );
}

/**
 * True when every connected page reported the daemon's SDK version.
 *
 * An empty list is not a match: `Array.every` is true for no pages, and no pages is the case that
 * still restarts the daemon. A page that did not report a version does not match.
 */
function pagesMatchDaemon(
  pageSdkVersions: readonly (string | undefined)[],
  daemonVersion: string,
): boolean {
  if (0 === pageSdkVersions.length) {
    return false;
  }
  return pageSdkVersions.every((version) => 0 === compareVersions(version, daemonVersion));
}

/**
 * Pages sit on the older daemon. Restarting it now moves the daemon to the agent and skews every
 * page (#1709). The SDK update is the step that puts all three on one version.
 */
function sdkUpdateConverges(daemonVersion: string, agentVersion: string): string {
  return (
    `The connected pages run SDK ${daemonVersion}, the same version as this daemon. ` +
    `\`reticle stop\` starts a daemon at ${agentVersion} and skews every page. ` +
    `${sdkFix(agentVersion)} ` +
    `That SDK update puts the pages, the daemon and the agent on one version. ` +
    'Restart the daemon only after the pages load the new SDK.'
  );
}

/**
 * The newest page SDK version that is newer than `agentVersion`, or undefined when no page is.
 *
 * The agent's MCP server starts the daemon. When a page is newer than it, `reticle stop` only
 * starts a daemon at the same old version again, and the advice loops.
 */
function newestPageAhead(
  pageSdkVersions: readonly (string | undefined)[],
  agentVersion: string,
): string | undefined {
  let newest: string | undefined;
  for (const version of pageSdkVersions) {
    const ahead = compareVersions(version, agentVersion);
    if (version === undefined || ahead === undefined || ahead <= 0) {
      continue;
    }
    const order = newest === undefined ? 1 : compareVersions(version, newest);
    if (order !== undefined && order > 0) {
      newest = version;
    }
  }
  return newest;
}

/** The MCP server is the old part: a daemon restart comes back at its version. */
function mcpServerIsOld(agentVersion: string, pageVersion: string): string {
  return (
    `The connected pages run SDK ${pageVersion}, but the agent's MCP server is ${agentVersion}. ` +
    `The MCP server starts the daemon, so \`reticle stop\` starts a ${agentVersion} daemon again. ` +
    'Do not stop the daemon. Tell the human to run `reticle update`: it rewrites an older ' +
    '`@reticlehq/server@X` pin in the MCP config. Or update the MCP entry (or the Reticle plugin) to ' +
    `@reticlehq/server@${pageVersion} or later, clear a cached npx copy, and restart the agent.`
  );
}

// Older daemon that may be shared (#2274). The page follows the .reticle.json port, so a second
// daemon on its own port works without stopping this one.
function sharedDaemonIsOld(agentVersion: string): string {
  return (
    'A daemon outlives the agents attached to it, so it keeps serving its OWN code until it ' +
    'restarts. Run `reticle stop` and retry only when no other agent uses this daemon. ' +
    'If other agents use it, do not stop it. Start a daemon of your version on a free port for ' +
    `this project: set "port": <port> in .reticle.json, run \`npx @reticlehq/server@${agentVersion} ` +
    'serve --port <port>`, restart the dev server so that the page dials <port>, and run the CLI ' +
    'with RETICLE_PORT=<port>.'
  );
}

/**
 * The fix line for another Reticle process that disagrees with the daemon it attached to.
 *
 * Branches on DIRECTION, which the old unconditional `reticle stop` did not (#618). Restarting the
 * daemon converges the pair only when the daemon is the OLDER half. When the daemon is newer — the
 * common case, because the MCP registration pins one `@reticlehq/server` version (`init` writes it,
 * see `npxServerArgs`) and the agent keeps starting that pin while a CLI update moved the daemon on
 * — `reticle stop` starts another newer daemon and leaves the same two contract hashes with the roles unchanged. Nothing the agent can do converges that, so say so and
 * ask for the one thing that does, exactly as the SDK branch already does when the page is stale.
 *
 * It also branches on the connected pages' SDK versions (#1709). When the daemon is the older half
 * and every connected page runs that same version, a restart replaces one mismatch with a wider
 * one: the new daemon and every page. Name the SDK update instead. No pages, or pages already on
 * the agent's version, still restart the daemon, unless it is shared (#2274).
 *
 * Both versions are named by ROLE, not by which side is calling: this is read from both ends — a
 * CLI judging the daemon it attached to, and the daemon judging an agent that announced itself —
 * and the advice depends on which piece is behind, not on who noticed.
 */
export function daemonFix(
  daemonVersion: string | undefined,
  agentVersion: string | undefined,
  pageSdkVersions: readonly (string | undefined)[] = [],
): string {
  const order =
    agentVersion === undefined ? undefined : compareVersions(daemonVersion, agentVersion);
  if (order !== undefined && order > 0) {
    return (
      'The daemon is NEWER than this process, so `reticle stop` will not converge them — it would ' +
      'replace it with another newer daemon and leave the same mismatch. The MCP entry of the agent ' +
      `probably pins \`@reticlehq/server@${String(agentVersion)}\`, and a restart of the agent loads ` +
      'that same pin. Tell the human to run `reticle update`, which rewrites an older pin in the MCP ' +
      'config, then restart the agent so it spawns a current MCP server, then retry.'
    );
  }
  const pageAhead =
    agentVersion === undefined ? undefined : newestPageAhead(pageSdkVersions, agentVersion);
  if (agentVersion !== undefined && pageAhead !== undefined) {
    return mcpServerIsOld(agentVersion, pageAhead);
  }
  if (
    order !== undefined &&
    order < 0 &&
    daemonVersion !== undefined &&
    agentVersion !== undefined &&
    pagesMatchDaemon(pageSdkVersions, daemonVersion)
  ) {
    return sdkUpdateConverges(daemonVersion, agentVersion);
  }
  if (order !== undefined && order < 0 && agentVersion !== undefined) {
    return sharedDaemonIsOld(agentVersion);
  }
  return (
    'A daemon outlives the agents attached to it, so it keeps serving its OWN code until it restarts ' +
    '— anything fixed in the newer package is simply absent. Run `reticle stop` and retry to replace ' +
    'it (other agents on that daemon will need to reconnect).'
  );
}

/**
 * Playwright wording when a CDP call cannot bind to the page.
 *
 * Under SDK/daemon version skew this text is a LIE: the page is still connected (DOM tools work),
 * and the agent spends turns re-acquiring leases and asking a human to sign into a fresh profile
 * (#688). Matched only so we can replace it with the skew sentence already on the session.
 */
const PLAYWRIGHT_CLOSED_ERROR =
  /target (?:page|context|browser) has been closed|browser has been closed|browser has disconnected/i;

/** True when `error` is Playwright's closed-target class — not proof the tab is gone. */
export function isPlaywrightClosedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return PLAYWRIGHT_CLOSED_ERROR.test(message);
}

/**
 * Replace a closed-target throw with the session's skew sentence when we already know the pair is
 * mismatched. Undefined when there is no skew to name, or the throw is something else.
 */
export function rewriteClosedAsSkew(error: unknown, skew: string | undefined): Error | undefined {
  if (skew === undefined || !isPlaywrightClosedError(error)) {
    return undefined;
  }
  return new Error(skew);
}
