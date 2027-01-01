import * as http from 'node:http';
import { z } from 'zod';
import { STATUS_HOLD_QUERY, STATUS_PATH } from '@reticlehq/core';
import { loopbackAgent } from '@/surface/loopback-agent.js';
import { daemonAuthHeaders } from './daemon-auth.js';
import { resolveProbeHost } from './probe-host.js';

/**
 * The impure half of `probePresence`: ask the port whether a Reticle daemon is answering.
 *
 * It lives beside `port-presence.ts` rather than in `launch/` because every caller of
 * `probePresence` passes it — status, doctor, kill, verify, drive, the daemon lifecycle and the
 * MCP wake path all spell `probePresence(port, { tcpOpen: probeDaemon, status: fetchStatus })`.
 * Filed under `launch/` it read as a launcher helper, and it is not one; the proxy could not reach
 * it there without inventing a dependency on a directory it has no other business with.
 *
 * The rule it feeds stays pure and socket-free in `port-presence.ts`. That split is deliberate: a
 * probe that starts lying is a different failure from a rule that does.
 */

/** How long the daemon /status probe waits before giving up — a local loopback call is near-instant. */
const STATUS_PROBE_TIMEOUT_MS = 1000;

/**
 * The fields every Reticle daemon's `/status` has carried, which no stranger's is likely to.
 *
 * Any JSON used to count. An unrelated MCP server on the port init chose answered `/status` with its
 * own body, was adopted as the daemon, the page's bridge dial got WebSocket 404s, and init blamed the
 * dev server. `contract` is NOT required: a daemon from before it existed is still Reticle, and has
 * to be recognised as one so init can replace it as skewed rather than call it a stranger.
 */
const ReticleStatusSchema = z
  .object({
    running: z.literal(true),
    version: z.string().min(1),
    sessions: z.array(z.unknown()),
  })
  .passthrough();

/**
 * How long the second `/status` attempt waits. A daemon that is busy (starting a browser, under load
 * on a slow machine) can take longer than the first limit, and must not be read as a stranger.
 */
const STATUS_RETRY_TIMEOUT_MS = 5000;

/** What a daemon answers a request whose pairing token it does not accept. */
const HTTP_UNAUTHORIZED = 401;

/**
 * One `/status` request. `failed`: no answer (error or timeout); `body`: what an answer parsed to;
 * `refused`: the answer was a 401.
 */
type StatusAttempt =
  | { readonly failed: true }
  | { readonly failed: false; readonly body: unknown; readonly refused: boolean };

function askStatus(
  port: number,
  host: string,
  hold: boolean,
  timeoutMs: number,
  agent: http.Agent | false,
): Promise<StatusAttempt> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        host,
        port,
        path: hold ? `${STATUS_PATH}?${STATUS_HOLD_QUERY}=1` : STATUS_PATH,
        timeout: timeoutMs,
        agent,
        headers: daemonAuthHeaders(host),
      },
      (res) => {
        const refused = HTTP_UNAUTHORIZED === res.statusCode;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => {
          try {
            const parsed = ReticleStatusSchema.safeParse(JSON.parse(body));
            resolve({ failed: false, body: parsed.success ? parsed.data : undefined, refused });
          } catch {
            resolve({ failed: false, body: undefined, refused });
          }
        });
      },
    );
    req.on('error', () => resolve({ failed: true }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ failed: true });
    });
  });
}

/**
 * GET the daemon's /status JSON. Resolves to the parsed body, or undefined on any failure —
 * including a body that is not a Reticle daemon's, so every caller reads a stranger as absent and
 * `probePresence` calls the port FOREIGN.
 *
 * A request that gets NO answer (an error or a timeout) is asked once more, on a fresh socket and
 * with a longer limit. Reported from the field: on Windows a proxy refused the user's own daemon, of
 * the same version and running, as a stranger's port. Either `/status` took longer than the first
 * limit, or the request went out on a pooled keep-alive socket that a restarted daemon had closed.
 * A port that answers with a body that is not a daemon's is not asked again: that is a stranger.
 *
 * `host` defaults to the one the daemon is configured to bind: `RETICLE_HOST`, else loopback.
 * `bootSession` passes its own (reticlehq/reticle#1165 review).
 */
export async function fetchStatus(
  port: number,
  host: string = resolveProbeHost(),
  /** Also tell the daemon a setup run is waiting on it, so it does not idle out mid-wait. */
  hold = false,
  /** A longer limit, for a caller that must not mistake a busy daemon for a stuck one. */
  timeoutMs: number = STATUS_PROBE_TIMEOUT_MS,
): Promise<unknown> {
  const answer = await askStatusTwice(port, host, hold, timeoutMs);
  return answer.failed ? undefined : answer.body;
}

/**
 * `fetchStatus`, with a 401 counted as an answer. For the caller that stops a stuck daemon: one that
 * refuses this process's token is running, and other agents can be using it.
 */
export async function fetchStatusOrRefusal(
  port: number,
  host: string = resolveProbeHost(),
  timeoutMs: number = STATUS_PROBE_TIMEOUT_MS,
): Promise<unknown> {
  const answer = await askStatusTwice(port, host, false, timeoutMs);
  if (answer.failed) {
    return undefined;
  }
  return answer.refused ? { refused: true } : answer.body;
}

async function askStatusTwice(
  port: number,
  host: string,
  hold: boolean,
  timeoutMs: number,
): Promise<StatusAttempt> {
  // Shares the proxy's keep-alive agent: the proxy calls this on every reconnect, and a socket per
  // probe is the same churn the POST leg was fixed for. The second attempt does not.
  const first = await askStatus(port, host, hold, timeoutMs, loopbackAgent);
  if (!first.failed) {
    return first;
  }
  return askStatus(port, host, hold, Math.max(timeoutMs, STATUS_RETRY_TIMEOUT_MS), false);
}

/**
 * The daemon's own process id from its `/status` body, or null.
 *
 * A body that answered the schema is a Reticle daemon, but an older one does not report a pid. Null
 * then, so `kill` refuses rather than pretending it can signal a process it cannot name (#1243).
 */
export function daemonPidFromStatus(status: unknown): number | null {
  if ('object' !== typeof status || null === status) {
    return null;
  }
  const pid = (status as { pid?: unknown }).pid;
  return 'number' === typeof pid && Number.isInteger(pid) && 0 < pid ? pid : null;
}

/** One connected tab as `reticle status` reports it — the at-a-glance health line. */
interface StatusSession {
  sessionId: string;
  url: string;
  projectId?: string;
  /** The page's own title. Absent when the page has none, or on a daemon too old to send it. */
  title?: string;
  throttled: boolean;
  /**
   * The tab is backgrounded. Reported by the daemon on every session; `false` on one too old to say,
   * which reads as visible — the conservative answer, since it keeps the reuse this command has
   * always done rather than opening a tab on a guess.
   */
  hidden: boolean;
  stale: boolean;
  pendingMarks: number;
  /** The tab is attached and answering nothing — see Session.unresponsive. Absent on an older daemon. */
  unresponsive?: true;
  /** Since the SDK last sent anything, heartbeats included. Absent on a body that did not say. */
  lastSeenMs?: number;
}

/**
 * Reduce the daemon's /status JSON to the compact view `reticle status` prints. Pure: narrows the
 * untrusted wire payload (never `any`) and tolerates a missing/partial body so a malformed response
 * degrades to "running, 0 sessions" instead of throwing.
 */
export function summarizeStatus(payload: unknown): {
  sessionCount: number;
  sessions: StatusSession[];
  why?: string;
  /** The same diagnosis without the differential, for a surface a person reads. */
  whyLead?: string;
  /** The code of that diagnosis. Absent on a daemon older than the field. */
  whyReason?: string;
  /** The url of the page the daemon refused. Absent on a daemon older than the field. */
  refusedUrl?: string;
} {
  if (typeof payload !== 'object' || null === payload) {
    return { sessionCount: 0, sessions: [] };
  }
  const obj = payload as Record<string, unknown>;
  // Carried through to the printed line: with no sessions this is the whole answer, and dropping it
  // here would silently undo the reason it is on the wire.
  const why = 'string' === typeof obj['why'] ? obj['why'] : undefined;
  // Absent on a daemon older than this field, which is why every reader falls back to `why`.
  const whyLead = 'string' === typeof obj['whyLead'] ? obj['whyLead'] : undefined;
  const whyReason = 'string' === typeof obj['whyReason'] ? obj['whyReason'] : undefined;
  const refusedUrl = 'string' === typeof obj['refusedUrl'] ? obj['refusedUrl'] : undefined;
  const raw = Array.isArray(obj['sessions']) ? obj['sessions'] : [];
  const sessions = raw
    .map((s): StatusSession | null => {
      if (typeof s !== 'object' || null === s) {
        return null;
      }
      const r = s as Record<string, unknown>;
      const sessionId = 'string' === typeof r['sessionId'] ? r['sessionId'] : '';
      if ('' === sessionId) {
        return null;
      }
      return {
        sessionId,
        url: 'string' === typeof r['url'] ? r['url'] : '',
        ...('string' === typeof r['projectId'] && 0 < r['projectId'].length
          ? { projectId: r['projectId'] }
          : {}),
        ...('string' === typeof r['title'] && 0 < r['title'].length ? { title: r['title'] } : {}),
        throttled: true === r['throttled'],
        hidden: true === r['hidden'],
        stale: true === r['stale'],
        pendingMarks: 'number' === typeof r['pendingMarks'] ? r['pendingMarks'] : 0,
        ...(true === r['unresponsive'] ? { unresponsive: true as const } : {}),
        ...('number' === typeof r['lastSeenMs'] ? { lastSeenMs: r['lastSeenMs'] } : {}),
      };
    })
    .filter((s): s is StatusSession => s !== null);
  const sessionCount =
    'number' === typeof obj['sessionCount'] ? obj['sessionCount'] : sessions.length;
  return {
    sessionCount,
    sessions,
    ...(why === undefined ? {} : { why }),
    ...(whyLead === undefined ? {} : { whyLead }),
    ...(whyReason === undefined ? {} : { whyReason }),
    ...(refusedUrl === undefined ? {} : { refusedUrl }),
  };
}
