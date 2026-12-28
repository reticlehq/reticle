import * as http from 'node:http';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  MCP_SSE_PATH,
  MCP_MESSAGE_PATH,
  MCP_SHUTDOWN_EVENT,
  STATUS_PATH,
  STATUS_HOLD_QUERY,
  DRIVE_PATH,
  DESKTOP_EVENT_PATH,
  SHUTDOWN_PATH,
  PROXY_ID_PARAM,
} from '@reticlehq/core';
import { getSessionMetrics } from '@/telemetry/session-metrics.js';
import {
  agentPeerSkew,
  agentSessionOf,
  AGENT_SESSION_PARAM,
  PEER_VERSION_PARAM,
  PEER_CONTRACT_PARAM,
} from '@/command/version/peer-announce.js';
import { log } from '@/log.js';
import {
  isLoopbackHost,
  isLocalWebOrigin,
  isLoopbackPeer,
  requestToken,
  tokensMatch,
} from '@/portal/bridge/token-auth.js';
import {
  HOOK_STREAM_PATH,
  PANEL_CONTROL_PATH,
  PanelControlSchema,
  type PanelControl,
} from '@reticlehq/core/hooks';

/** What a POST /control body must be. */
const CONTROL_SHAPE = 'expected { control, sessionId? }';
import { clientDirectoryFromPeer, runWithClientDirectory } from '@/hooks/client-directory.js';
import { LOOPBACK_IDLE_MS } from './loopback-agent.js';

/** What the session side did with a panel control: given to a session, or refused with a reason. */
export type PanelControlResult =
  { applied: true; sessionId: string } | { applied: false; reason: string };

export interface SharedServer {
  readonly httpServer: http.Server;
  /**
   * Register a factory that creates a fresh McpServer per SSE connection.
   * The MCP SDK's Protocol layer only supports one transport per Server instance,
   * so each concurrent Claude Code client needs its own McpServer.
   * Must be called before listen.
   */
  attachMcp(
    factory: (peerSkew?: string, proxyId?: string, agentSession?: string) => McpServer,
  ): void;
  /**
   * SDK version of each page connected when an agent attaches.
   * The daemon skew advice reads this so it does not tell the agent to restart over matching pages.
   */
  attachPageSdkVersions(provider: () => readonly (string | undefined)[]): void;
  /** Register the JSON the daemon returns from GET /status (live sessions + health for `reticle status`). */
  /** `held`: the request carried STATUS_HOLD_QUERY — a setup run is waiting on this daemon. */
  attachStatus(provider: (held: boolean) => unknown): void;
  /**
   * Register the handler behind POST /drive: open a driveable browser at `url` and answer with the
   * session it registered.
   *
   * This is how `reticle drive` stops fighting the daemon for the bridge port. The daemon already
   * owns the browser plane, so driving is a request to it — see cli/drive/drive-attach.ts. Left
   * unattached, the route 404s, which is exactly what a newer CLI needs to hear from an older daemon.
   */
  attachDrive(provider: (url: string) => Promise<unknown>): void;
  /**
   * Register the handler behind POST /desktop/event: Reticle Desktop's telemetry moments, sent to
   * the engine it bundles. The handler returns false for a body it refused (400). Left unattached,
   * the route 404s.
   */
  attachDesktopEvents(handler: (body: unknown) => boolean): void;
  /**
   * Register the handler behind POST /shutdown: the daemon's normal shutdown path. Only a loopback
   * caller with the pairing token reaches it. Left unattached, the route 404s, and the caller falls
   * back to a signal.
   */
  attachShutdown(handler: () => void): void;
  /**
   * Register the reader behind GET /events: the hook bus as server-sent events, which the control
   * panel reads a run from in every realm. Loopback with the pairing token only, as /shutdown: it
   * carries page addresses and step text. Left unattached, the route 404s.
   */
  attachEvents(serve: (req: http.IncomingMessage, res: http.ServerResponse) => void): void;
  /**
   * Register the handler behind POST /control: what the person did on the control panel, given to
   * the session it is for. Loopback with the pairing token, JSON only (as /drive: a page on another
   * localhost port cannot send it without a preflight we never answer). Left unattached, it 404s.
   */
  attachControl(handle: (control: PanelControl) => PanelControlResult): void;
  /**
   * Register a callback fired when the AGENT presence changes — true when the first MCP client (any
   * agent: Codex/OpenCode/Claude/Hermes) connects, false when the last one disconnects. Agent-
   * independent: the MCP connection lives exactly as long as the agent session, so its presence IS
   * "is an agent attached?". The daemon uses this to tell the panel "agent live" vs "agent stopped".
   */
  attachAgentPresence(cb: (connected: boolean) => void): void;
  /**
   * Tell every attached MCP proxy that this daemon is retiring, BEFORE the sockets go.
   *
   * The proxy sees a clean stream end whether the daemon shut down on schedule or died under it, so
   * without this the two are one row and the transport-stability metric is dominated by the designed
   * case. Separate from `close()` because it must run before the shutdown work rather than during it:
   * `close()` is also the cleanup path of a start that failed, where there is nobody to tell.
   */
  announceShutdown(): void;
  close(): Promise<void>;
}

/**
 * Creates a shared HTTP server that handles both the WebSocket bridge (browser SDK) and the
 * SSE MCP transport (Claude/agent). Does NOT call listen — caller controls that.
 *
 * Routes:
 * GET /mcp/sse → establishes SSE MCP session
 * POST /mcp/message → routes MCP messages to an active SSE session
 * WS /reticle → browser SDK connections (via WebSocketServer)
 */
export function createSharedServer(options: { token?: string } = {}): SharedServer {
  type McpFactory = (peerSkew?: string, proxyId?: string, agentSession?: string) => McpServer;
  let mcpFactory: McpFactory | undefined;
  let pageSdkVersions: () => readonly (string | undefined)[] = () => [];
  let statusProvider: ((held: boolean) => unknown) | undefined;
  let driveProvider: ((url: string) => Promise<unknown>) | undefined;
  let desktopEvents: ((body: unknown) => boolean) | undefined;
  let shutdownHandler: (() => void) | undefined;
  let eventsServer: ((req: http.IncomingMessage, res: http.ServerResponse) => void) | undefined;
  let controlHandler: ((control: PanelControl) => PanelControlResult) | undefined;
  let agentPresence: ((connected: boolean) => void) | undefined;
  const transports = new Map<string, SSEServerTransport>();
  /**
   * The raw response behind each SSE session, so the shutdown announcement can be written as an SSE
   * frame the proxy reads and the agent never sees. `SSEServerTransport.send` only speaks JSON-RPC,
   * and this message is addressed to the proxy rather than to the client behind it.
   */
  const sseStreams = new Map<string, http.ServerResponse>();
  /** The version each attached agent's MCP server announced, by SSE session. */
  const peerVersions = new Map<string, string>();
  const token = options.token;

  // The agent control plane (MCP transport) and /status carry the same trust as the browser WS: a
  // loopback peer is trusted (the local stdio proxy and `reticle status` dial loopback unless
  // RETICLE_HOST names another address, and then send the token), but any non-loopback peer must
  // present the pairing token. Without this, binding the daemon beyond loopback
  // (RETICLE_HOST) would expose reticle_act/reticle_navigate and session enumeration to the whole network even
  // though the WS demanded a token. When no token is configured the bind is loopback-only anyway.
  //
  // Loopback-peer trust alone is not enough: a DNS-rebound webpage reaches us AS a loopback peer while
  // its browser sends the attacker's original Host/Origin. So the loopback-trust tier additionally
  // requires a loopback Host header and a loopback-or-absent Origin/Referer — the same rebinding
  // defense the WS bridge has (#originAllowed). A rebound page fails those and falls through to the
  // token check (which it cannot satisfy). Legitimate remote clients on a RETICLE_HOST bind present the
  // token instead of relying on loopback trust, so this never breaks them.
  const authorized = (req: http.IncomingMessage, url: URL): boolean => {
    const localClient =
      isLoopbackPeer(req.socket.remoteAddress) &&
      isLoopbackHost(req.headers.host) &&
      isLocalWebOrigin(req.headers.origin, req.headers.referer);
    if (localClient) {
      return true;
    }
    if (token === undefined) {
      return false;
    }
    return tokensMatch(token, requestToken(req, url));
  };

  const httpServer = http.createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    // Node's HTTP parser accepts request targets the WHATWG URL parser refuses (`//` among them), and
    // a throw in a `request` listener is an uncaughtException — which the daemon answers by exiting,
    // taking every agent and every browser session on this port with it, from whichever project. One
    // malformed line on a loopback socket, and it lands BEFORE the authorization check below, so
    // nothing had to be trusted to send it.
    const url = parseRequestTarget(rawUrl);
    if (null === url) {
      log('http_bad_request_target', {});
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('bad request target');
      return;
    }
    const path = url.pathname;

    if (
      path === STATUS_PATH ||
      path === DRIVE_PATH ||
      path === DESKTOP_EVENT_PATH ||
      path === MCP_SSE_PATH ||
      path === MCP_MESSAGE_PATH
    ) {
      if (!authorized(req, url)) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('unauthorized');
        return;
      }
    }

    if ('GET' === req.method && path === STATUS_PATH) {
      // A setup run waiting on this daemon says so on its polls; see daemon-usefulness.
      const held = url.searchParams.has(STATUS_HOLD_QUERY);
      const status: unknown = statusProvider?.(held) ?? { running: true };
      // The attached agents' MCP versions, so `restart` can say whom it is about to strand (#812).
      const body = JSON.stringify(
        'object' === typeof status && null !== status && 0 < peerVersions.size
          ? { ...status, mcpPeers: [...peerVersions.values()] }
          : status,
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }

    if ('GET' === req.method && path === HOOK_STREAM_PATH) {
      if (!isLoopbackPeer(req.socket.remoteAddress) || token === undefined) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('forbidden');
        return;
      }
      if (!tokensMatch(token, requestToken(req, url))) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('unauthorized');
        return;
      }
      if (eventsServer === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      eventsServer(req, res);
      return;
    }

    if ('POST' === req.method && path === PANEL_CONTROL_PATH) {
      if (!isLoopbackPeer(req.socket.remoteAddress) || token === undefined) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('forbidden');
        return;
      }
      if (!tokensMatch(token, requestToken(req, url))) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('unauthorized');
        return;
      }
      if (!isJsonRequest(req)) {
        res.writeHead(415, { 'Content-Type': 'text/plain' });
        res.end('expected content-type: application/json');
        return;
      }
      const handle = controlHandler;
      if (handle === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      readBody(req)
        .then((body) => {
          const parsed = PanelControlSchema.safeParse(JSON.parse(body || '{}'));
          if (!parsed.success) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end(CONTROL_SHAPE);
            return;
          }
          const result = handle(parsed.data);
          res.writeHead(result.applied ? 200 : 409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        })
        .catch(() => {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end(CONTROL_SHAPE);
        });
      return;
    }

    if ('POST' === req.method && path === SHUTDOWN_PATH) {
      // Stricter than the routes above: loopback alone is not enough to stop a daemon that serves
      // every agent on this machine. The caller must also show the pairing token.
      if (!isLoopbackPeer(req.socket.remoteAddress) || token === undefined) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('forbidden');
        return;
      }
      if (!tokensMatch(token, requestToken(req, url))) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('unauthorized');
        return;
      }
      const handler = shutdownHandler;
      if (handler === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      // Answer first: the shutdown closes this server.
      res.writeHead(202, { 'Content-Type': 'text/plain' });
      res.end('stopping', () => handler());
      return;
    }

    if ('POST' === req.method && path === DESKTOP_EVENT_PATH) {
      answerDesktopEvent(req, res, desktopEvents);
      return;
    }

    if ('POST' === req.method && path === DRIVE_PATH) {
      if (driveProvider === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      // A state-changing route must require a content type that a browser cannot send without a
      // preflight. `text/plain`, `application/x-www-form-urlencoded` and `multipart/form-data` make
      // a POST a CORS SIMPLE request: the browser sends it cross-origin with no preflight, and
      // blocking the response afterwards does not un-drive the browser. Since loopback origins are
      // authorized here by design, any page on any localhost port could otherwise reach this route
      // by guessing ours, and drive a browser to a URL it chose.
      //
      // Requiring `application/json` forces a preflight, which the browser will not complete without
      // our opt-in, and we do not opt in. One header check closes the whole class.
      if (!isJsonRequest(req)) {
        res.writeHead(415, { 'Content-Type': 'text/plain' });
        res.end('expected content-type: application/json');
        return;
      }
      const provider = driveProvider;
      readBody(req)
        .then(async (body) => {
          const url = urlFromDriveRequest(body);
          if (url === undefined) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end('drive requires a url');
            return;
          }
          // Before the browser is asked for anything. See driveSchemeRefusal.
          const refusal = driveSchemeRefusal(url);
          if (refusal !== undefined) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end(refusal);
            return;
          }
          // A refusal is an ANSWER. The caller is a foreground CLI waiting on this socket: a thrown
          // handler that took the response down with it would hang `reticle drive` on a request
          // that can never complete — the same shape of silence the raw EADDRINUSE bind had.
          const payload = await provider(url).catch((err: unknown) => ({
            error: err instanceof Error ? err.message : String(err),
          }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        })
        .catch((err: unknown) => {
          log('drive_request_error', { error: err instanceof Error ? err.message : String(err) });
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('drive failed');
        });
      return;
    }

    if ('GET' === req.method && path === MCP_SSE_PATH) {
      // The agent's MCP server announces itself here, on the connect it already makes. The daemon is
      // the single judge of skew, so this is where the third pair is decided — and unlike the CLI's
      // own check (a stderr line no agent reads), a nudge queued here rides out on the agent's next
      // tool result. That is the pair the user hits after `npm update`: a cached npx MCP package
      // talking to a daemon from a different build.
      const peerSkew = agentPeerSkew(
        url.searchParams.get(PEER_VERSION_PARAM),
        url.searchParams.get(PEER_CONTRACT_PARAM),
        pageSdkVersions(),
      );
      if (mcpFactory === undefined) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('MCP server not ready');
        return;
      }
      // Fresh McpServer per connection: the MCP SDK's Protocol layer only supports
      // one active transport per Server instance, so concurrent clients each need
      // their own instance backed by the same shared ToolDeps.
      // Handed to THIS connection's server only: the skew is about this agent, not the daemon (#1136).
      // The agent's own session id, so this connection's episode joins the agent hooks' records.
      const mcpServer = mcpFactory(
        peerSkew,
        proxyIdOf(url.searchParams.get(PROXY_ID_PARAM)),
        agentSessionOf(url.searchParams.get(AGENT_SESSION_PARAM)),
      );
      const transport = new SSEServerTransport(MCP_MESSAGE_PATH, res);
      const sid = transport.sessionId;
      transports.set(sid, transport);
      sseStreams.set(sid, res);
      const peerVersion = url.searchParams.get(PEER_VERSION_PARAM);
      if (null !== peerVersion && 0 < peerVersion.length) {
        peerVersions.set(sid, peerVersion);
      }
      if (1 === transports.size) {
        agentPresence?.(true);
      } // first agent attached
      res.on('close', () => {
        transports.delete(sid);
        sseStreams.delete(sid);
        peerVersions.delete(sid);
        transport.close().catch(() => undefined);
        mcpServer.close().catch(() => undefined);
        log('mcp_client_disconnected', { sessionId: sid });
        // The one part of `endReason` a query cannot derive: "the client detached" and "the agent
        // stopped asking" produce identical counters and are different findings.
        try {
          getSessionMetrics().recordClientLeft();
        } catch {
          /* a counter must never affect a disconnect path */
        }
        if (0 === transports.size) {
          agentPresence?.(false);
        } // last agent detached → it's the human's turn
      });
      mcpServer
        .connect(transport)
        .then(() => {
          log('mcp_client_connected', { sessionId: sid });
          // The telemetry for this moved to `oninitialized`, where the client has said its name.
          // An SSE stream that opens here and never handshakes is a probe, not a client, and
          // reporting it from this point produced a row that could never name who attached.
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          log('mcp_connect_error', { error: message });
        });
      return;
    }

    if ('POST' === req.method && path === MCP_MESSAGE_PATH) {
      const sessionId = url.searchParams.get('sessionId');
      if (null === sessionId) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('missing sessionId');
        return;
      }
      const transport = transports.get(sessionId);
      if (transport === undefined) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('session not found');
        return;
      }
      const clientDirectory = clientDirectoryFromPeer(
        isLoopbackPeer(req.socket.remoteAddress),
        req.headers,
      );
      const deliver = (): Promise<void> => transport.handlePostMessage(req, res);
      const posted =
        clientDirectory === undefined
          ? deliver()
          : runWithClientDirectory(clientDirectory, deliver);
      posted.catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        log('mcp_message_error', { error: message });
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });

  function attachStatus(provider: (held: boolean) => unknown): void {
    statusProvider = provider;
  }

  function attachDesktopEvents(handler: (body: unknown) => boolean): void {
    desktopEvents = handler;
  }

  function attachDrive(provider: (url: string) => Promise<unknown>): void {
    driveProvider = provider;
  }

  function attachShutdown(handler: () => void): void {
    shutdownHandler = handler;
  }

  function attachEvents(
    serve: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): void {
    eventsServer = serve;
  }

  function attachControl(handle: (control: PanelControl) => PanelControlResult): void {
    controlHandler = handle;
  }

  function attachAgentPresence(cb: (connected: boolean) => void): void {
    agentPresence = cb;
  }

  function attachMcp(factory: McpFactory): void {
    mcpFactory = factory;
  }

  function attachPageSdkVersions(provider: () => readonly (string | undefined)[]): void {
    pageSdkVersions = provider;
  }

  function announceShutdown(): void {
    for (const [sid, stream] of sseStreams) {
      try {
        stream.write(`event: ${MCP_SHUTDOWN_EVENT}\ndata: {}\n\n`);
      } catch {
        // A stream we cannot write to is a proxy that already left. Announcing a shutdown must never
        // be the reason a shutdown fails.
        log('mcp_shutdown_announce_failed', { sessionId: sid });
      }
    }
  }

  async function close(): Promise<void> {
    for (const transport of transports.values()) {
      await transport.close();
    }
    transports.clear();
    sseStreams.clear();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => {
        // A server that never listened is already closed, and saying so is not an error worth
        // propagating. It matters because this close() runs on the CLEANUP path of a failed
        // `--drive`: when the app URL is unreachable, the daemon tears down before `listen()` has
        // been called, Node rejects with ERR_SERVER_NOT_RUNNING, and that rejection REPLACES the
        // real cause. The user's app is down and the message they read is "Server is not running",
        // which blames Reticle for their dev server — traced live, where swallowing this turned the
        // same failure back into "net::ERR_CONNECTION_REFUSED at http://localhost:4312/".
        if (
          err !== undefined &&
          err !== null &&
          'ERR_SERVER_NOT_RUNNING' !== (err as NodeJS.ErrnoException).code
        ) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * The daemon's half of the keep-alive pact with `loopbackAgent`.
   *
   * Node's default is 5 seconds, and the proxy's POST leg is one request per JSON-RPC message. An
   * agent thinks for longer than 5s between tool calls essentially always, so with the default every
   * tool call had to open a fresh socket however the client was configured — which on Windows ends
   * in `ENOBUFS`. This has to stay ABOVE `LOOPBACK_IDLE_MS` so the CLIENT is always the side that
   * retires an idle socket: if the server closed first, the proxy would keep picking up sockets that
   * were already gone. It also has to stay below Node's 60s default `headersTimeout`.
   */
  httpServer.keepAliveTimeout = LOOPBACK_IDLE_MS + 10_000;

  return {
    httpServer,
    attachMcp,
    attachPageSdkVersions,
    attachStatus,
    attachDrive,
    attachDesktopEvents,
    attachShutdown,
    attachEvents,
    attachControl,
    attachAgentPresence,
    announceShutdown,
    close,
  };
}

/** Cap on a drive request body. A url is short; anything larger is not one. */
const MAX_DRIVE_BODY_BYTES = 8 * 1024;

/** Collect a request body, refusing one too large to be what this route accepts. */
/**
 * Is this a request a cross-origin page could NOT have sent without a preflight?
 *
 * The three CORS "simple" content types are the whole attack surface here, so anything that is not
 * JSON is refused rather than sniffed. Parameters are allowed (`application/json; charset=utf-8`)
 * because real clients send them.
 */
const JSON_MEDIA_TYPE = 'application/json';

/** A proxy id is a UUID. Anything else is not an id this daemon keys an agent by. */
const PROXY_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function proxyIdOf(raw: string | null): string | undefined {
  return null !== raw && PROXY_ID_SHAPE.test(raw) ? raw : undefined;
}

/**
 * POST /desktop/event: JSON only, for the same reason as /drive (a browser cannot send it cross-origin
 * without a preflight). 202 when the handler took the event, 400 when it refused the body.
 */
function answerDesktopEvent(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  handler: ((body: unknown) => boolean) | undefined,
): void {
  if (handler === undefined) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return;
  }
  if (!isJsonRequest(req)) {
    res.writeHead(415, { 'Content-Type': 'text/plain' });
    res.end('expected content-type: application/json');
    return;
  }
  readBody(req)
    .then((body) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = undefined;
      }
      const took = parsed !== undefined && handler(parsed);
      res.writeHead(took ? 202 : 400, { 'Content-Type': 'text/plain' });
      res.end(took ? 'sent' : 'not a desktop event');
    })
    .catch(() => {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('not a desktop event');
    });
}

function isJsonRequest(req: http.IncomingMessage): boolean {
  // Read through the typed accessor rather than indexing the header bag: the index signature is
  // `any`-shaped, and narrowing after an unsafe read is narrowing a lie.
  const value = req.headersDistinct['content-type']?.[0];
  if (undefined === value) {
    return false;
  }
  return JSON_MEDIA_TYPE === value.split(';')[0]?.trim().toLowerCase();
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > MAX_DRIVE_BODY_BYTES) {
        req.destroy();
        reject(new Error('body too large'));
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** The `url` out of a drive request body, or undefined when there isn't a usable one. Pure. */
/**
 * The schemes the daemon will open in a browser it owns.
 *
 * `drive` exists to drive a running web app, and nothing in the product hands this route anything
 * else — the desktop paths have their own runtimes and never come through here. So the allowlist
 * costs nothing real and closes a class outright.
 *
 * Kept deliberately small. `file:` reads the disk through a browser context WE opened, `data:` is a
 * page that came from nowhere, and `javascript:` is not a document at all. None of them is a thing
 * anybody drives.
 *
 * Worth stating what this is NOT: the CORS defence on the route already keeps a web page off it,
 * because a JSON content type forces a preflight nobody opts into. The caller reaching this check is
 * a local process, which already has broader access than the check removes. It is hygiene about what
 * the daemon will open on request, not a security boundary — and a refusal here should read as a
 * refusal, not an alarm.
 */
const DRIVEABLE_SCHEMES: readonly string[] = ['http:', 'https:'];

/** The scheme of `url`, or undefined when it is not a URL at all. */
function schemeOf(url: string): string | undefined {
  try {
    return new URL(url).protocol;
  } catch {
    return undefined;
  }
}

function driveSchemeRefusal(url: string): string | undefined {
  const scheme = schemeOf(url);
  if (scheme !== undefined && DRIVEABLE_SCHEMES.includes(scheme)) {
    return undefined;
  }
  // Names what it got, because the caller is a CLI printing this to somebody who typed the url and
  // needs to see which part of it was the problem.
  return (
    `unsupported scheme ${scheme ?? '(unparseable url)'} — reticle drive opens a running web app, ` +
    `so it accepts ${DRIVEABLE_SCHEMES.join(' and ')} only`
  );
}

function urlFromDriveRequest(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || null === parsed) {
    return undefined;
  }
  const url = (parsed as Record<string, unknown>)['url'];
  return 'string' === typeof url && url.length > 0 ? url : undefined;
}

/**
 * The one URL parse on the daemon's request path, and the only place allowed to do it.
 *
 * `null` for anything the parser refuses, so the caller answers rather than throwing. Exported for
 * nothing — it is here, next to its single caller, because a second copy of this parse elsewhere in
 * the handler would reintroduce the crash the guard exists to remove.
 */
function parseRequestTarget(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl, 'http://localhost');
  } catch {
    return null;
  }
}
