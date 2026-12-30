/**
 * What `GET /status` answers — the daemon describing itself.
 *
 * Carries the daemon's OWN version, because a daemon outlives every agent attached to it: after an
 * upgrade the new CLI attaches to the old daemon and serves its code, and until this field existed
 * there was no surface anywhere — not /status, not `reticle status` — naming the version actually
 * answering requests. See takeVersionSkewOnto in command/version/version-nudge.ts.
 */
import type { SessionInfo } from './portal/session/session-info.js';
import type { NoSessionReason } from '@reticlehq/core/telemetry';
import type { SessionManager } from './portal/session/session-manager.js';
import { CONTRACT_FINGERPRINT, ReticleEnv } from '@reticlehq/core';
import { SERVER_VERSION } from './command/version/identity/server-version.js';
import { instrumentationOf, type InstrumentedTab } from './portal/session/recorded-gaps.js';
import { normalizeOrigin } from './portal/bridge/origin/origin-follow.js';

interface StatusPayload {
  running: true;
  version: string;
  /**
   * The daemon's own process id. A CLI that finds a daemon but no listener — `lsof` does not exist
   * on Windows, and a daemon started from another checkout appears in no pid file — signals this
   * pid instead of reporting the port free (#1243).
   */
  pid: number;
  /** The wire contract this daemon speaks — what another process compares against, not the version. */
  contract: string;
  sessionCount: number;
  sessions: SessionInfo[];
  /**
   * Why nothing is connected — present ONLY when `sessionCount` is 0, so a diagnosis never prints
   * beside a live session.
   */
  why?: string;
  /**
   * The same diagnosis with the differential left off: the lead and the next action.
   *
   * Two fields because there are two readers. `why` is for an agent about to spend a drive on a
   * guess, and carries the ranked causes, the port-scan caveat and the lease offer. `whyLead` is
   * for a surface a PERSON reads: `reticle init` prints the daemon's account of a failed connect,
   * and was printing roughly five hundred words of it in one paragraph.
   */
  whyLead?: string;
  /**
   * The code of the same diagnosis. A CLI reads it to tell a refused page from an absent one,
   * because only the code, not the prose, is stable (#2435).
   */
  whyReason?: NoSessionReason;
  /**
   * The url of the page the bridge refused last, while that refusal is still current. A reader
   * compares it with its own url: the refusal can be another app's tab (#2435).
   */
  refusedUrl?: string;
  /** Port of the verify HTTP endpoint this daemon serves — present only when started with `--http`. */
  verifyPort?: number;
  /**
   * Each connected tab's instrumentation coverage and, once a verdict recorded a gap, the prompt for
   * a coding agent — what `reticle doctor` prints as its coverage line.
   */
  coverage?: TabCoverage[];
  /**
   * SDK version of each connected page, same order as the live tabs.
   * `null` means the page did not report a version. Absent when nothing is connected.
   */
  pageSdkVersions?: readonly (string | null)[];
  /**
   * Normalized extra browser origins currently allow-listed on this daemon. Absent when only
   * localhost is allowed. Restart and update paths read this to warn before dropping unsaved
   * origins (#2653).
   */
  allowedOrigins?: readonly string[];
}

type TabCoverage = { sessionId: string; url?: string } & ReturnType<typeof instrumentationOf>;

export function statusPayload(
  sessionCount: number,
  sessions: SessionInfo[],
  /** The no-session diagnosis, injected so this stays pure and the port probe stays off this path. */
  why?: string,
  verifyPort?: number,
  /** The short rendering of the same diagnosis. Absent on a daemon that has no provider wired. */
  whyLead?: string,
  /** The live tabs, for their coverage. */
  tabs: readonly InstrumentedTab[] = [],
  /**
   * SDK version of each connected page. `null` is a page that did not report one.
   * Absent when nothing is connected. A newer CLI reads this to choose skew advice (#1709).
   */
  pageSdkVersions: readonly (string | null)[] = [],
  /** The code of the no-session diagnosis. Absent on a daemon that has no provider wired. */
  whyReason?: NoSessionReason,
  /** The url of the page the bridge refused, from {@link currentRefusedUrl}. */
  refusedUrl?: string,
  /** Normalized extra browser origins currently allow-listed on this daemon (#2653). */
  allowedOrigins: readonly string[] = [],
): StatusPayload {
  return {
    running: true,
    version: SERVER_VERSION,
    pid: process.pid,
    contract: CONTRACT_FINGERPRINT,
    sessionCount,
    sessions,
    // Only when there is nothing to explain away: a diagnosis printed beside a live session would
    // contradict it.
    ...(0 === sessionCount && why !== undefined ? { why } : {}),
    ...(0 === sessionCount && whyLead !== undefined ? { whyLead } : {}),
    ...(0 === sessionCount && whyReason !== undefined ? { whyReason } : {}),
    ...(0 === sessionCount && refusedUrl !== undefined ? { refusedUrl } : {}),
    ...(verifyPort === undefined ? {} : { verifyPort }),
    ...(0 === tabs.length
      ? {}
      : {
          coverage: tabs.map((tab) => ({
            sessionId: tab.id,
            ...(tab.url === undefined ? {} : { url: tab.url }),
            ...instrumentationOf(tab),
          })),
        }),
    ...(0 === pageSdkVersions.length ? {} : { pageSdkVersions }),
    ...(0 === allowedOrigins.length ? {} : { allowedOrigins }),
  };
}

/**
 * The url of the page the bridge refused last, while no session has connected since.
 *
 * Same ordering rule as the no-session diagnosis: a session that connected after the refusal makes
 * the refusal history, not the current state of the bridge.
 */
export function currentRefusedUrl(
  sessions: Pick<SessionManager, 'lastClosure' | 'connectedSinceLastClosure'>,
): string | undefined {
  if (sessions.connectedSinceLastClosure()) {
    return undefined;
  }
  return sessions.lastClosure()?.page?.url;
}

/**
 * Why `serve --http` cannot claim success against an already-running daemon — or undefined when
 * that daemon already serves the verify HTTP endpoint on the wanted port.
 *
 * `serve` never hands flags to a daemon that is already up, so `--http`/`--http-port` against one
 * used to be accepted, dropped, and reported as success (#687). This is the read side of the
 * `verifyPort` field above: the daemon says which port it serves, and `serve` compares. A daemon
 * too old to report the field — or one that did not answer /status — reads as "not honoured",
 * which errs loud rather than green.
 */
export function verifyEndpointMismatch(status: unknown, wantedPort: number): string | undefined {
  const served =
    'object' === typeof status && status !== null
      ? (status as Record<string, unknown>)['verifyPort']
      : undefined;
  if (served === wantedPort) {
    return undefined;
  }
  const fix = 'stop it (`reticle stop`) and run `reticle serve --http` again';
  return 'number' === typeof served
    ? `the daemon already running serves the verify HTTP endpoint on :${String(served)}, not :${String(wantedPort)} — ${fix}`
    : `a daemon is already running without the verify HTTP endpoint — \`--http\` cannot be applied to it; ${fix}`;
}

/**
 * What a restart is about to do to the agents attached to the daemon whose `/status` this is, or
 * undefined when nothing.
 *
 * A restart puts this CLI's version on the daemon. An agent whose own MCP server is older stays
 * attached to a daemon it no longer matches, and a running agent cannot restart its own MCP server,
 * so the restart that was meant to converge the versions strands it instead (#812). Said before the
 * kill, with the way to restart at the version the attached agents run.
 */
export function strandedClientsNote(status: unknown, next = SERVER_VERSION): string | undefined {
  const raw =
    'object' === typeof status && null !== status
      ? (status as { mcpPeers?: unknown }).mcpPeers
      : undefined;
  const peers = Array.isArray(raw) ? raw.filter((v): v is string => 'string' === typeof v) : [];
  const behind = [...new Set(peers.filter((v) => v !== next))];
  const pin = behind[0];
  if (pin === undefined) {
    return undefined;
  }
  return (
    `warning: ${String(peers.length)} agent MCP server(s) are attached at ${behind.join(', ')}, ` +
    `and this restart runs the daemon at ${next}. They stay attached to a daemon they no longer ` +
    'match until their editor restarts its MCP server. To keep them working, restart at their ' +
    `version instead: npx @reticlehq/server@${pin} restart`
  );
}

/**
 * Warning printed before stopping a daemon whose active `allowedOrigins` are not all covered by the
 * origins the next daemon will load (`nextAllowedOrigins`), or undefined when nothing is lost.
 *
 * A daemon started with `RETICLE_ALLOWED_ORIGINS` in one shell loses that list when another shell
 * restarts it or `reticle update` stops it (#2653). Naming the origins before the stop tells the
 * user why their non-localhost app will lose connection and gives the command that saves them.
 */
export function unsavedOriginsNote(
  status: unknown,
  nextAllowedOrigins: readonly string[] | undefined,
): string | undefined {
  const raw =
    'object' === typeof status && null !== status
      ? (status as { allowedOrigins?: unknown }).allowedOrigins
      : undefined;
  if (!Array.isArray(raw) || 0 === raw.length) {
    return undefined;
  }
  const saved = new Set<string>();
  for (const entry of nextAllowedOrigins ?? []) {
    const normalized = normalizeOrigin(entry);
    if (null !== normalized) {
      saved.add(normalized);
    }
  }
  const lost: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if ('string' !== typeof entry) {
      continue;
    }
    const normalized = normalizeOrigin(entry);
    if (null === normalized || saved.has(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    lost.push(normalized);
  }
  if (0 === lost.length) {
    return undefined;
  }
  const toSave = [...saved, ...lost];
  return (
    `warning: this daemon allows ${lost.join(', ')}, which is not saved in .reticle.json or ` +
    `${ReticleEnv.ALLOWED_ORIGINS}. After a restart, those origins will be refused. ` +
    `Save them with \`reticle config --allowed-origins ${toSave.join(',')}\` so restarts keep them.`
  );
}
