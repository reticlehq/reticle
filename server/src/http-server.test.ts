import { afterEach, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  DESKTOP_EVENT_PATH,
  DRIVE_PATH,
  MCP_SHUTDOWN_EVENT,
  MCP_SSE_PATH,
  SHUTDOWN_PATH,
  STATUS_PATH,
} from '@reticlehq/core';
import { PEER_CONTRACT_PARAM, PEER_VERSION_PARAM } from './command/version/peer-announce.js';
import { SERVER_VERSION } from './command/version/identity/server-version.js';
import { createSharedServer, type SharedServer } from './surface/http-server.js';
import { HOOK_STREAM_PATH, PANEL_CONTROL_PATH } from '@reticlehq/core/hooks';

let shared: SharedServer | undefined;

afterEach(async () => {
  await shared?.close();
  shared = undefined;
});

function listen(server: SharedServer): Promise<number> {
  return new Promise((resolve) => {
    server.httpServer.listen(0, '127.0.0.1', () => {
      const addr = server.httpServer.address() as AddressInfo;
      resolve(addr.port);
    });
  });
}

function get(
  port: number,
  path: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path, headers }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      })
      .on('error', reject);
  });
}

describe('GET /status', () => {
  it('returns the attached status provider payload as JSON', async () => {
    shared = createSharedServer();
    shared.attachStatus(() => ({
      running: true,
      sessionCount: 1,
      sessions: [{ sessionId: 'demo', url: 'http://localhost:5173', throttled: false }],
    }));
    const port = await listen(shared);
    const res = await get(port, STATUS_PATH);
    expect(res.status).toBe(200);
    const parsed = JSON.parse(res.body) as { sessionCount: number; sessions: unknown[] };
    expect(parsed.sessionCount).toBe(1);
    expect(parsed.sessions).toHaveLength(1);
  });

  it('falls back to a minimal running body when no status provider is attached', async () => {
    shared = createSharedServer();
    const port = await listen(shared);
    const res = await get(port, STATUS_PATH);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ running: true });
  });

  it('still serves a loopback peer with no token even when a token IS configured (local trust)', async () => {
    // The token gate must never break the local stdio proxy / `reticle status`, which dial loopback by default.
    shared = createSharedServer({ token: 'a-secret-pairing-token' });
    const port = await listen(shared);
    const res = await get(port, STATUS_PATH);
    expect(res.status).toBe(200);
  });

  it('rejects a DNS-rebound request whose Host header is not loopback (no token configured)', async () => {
    // Rebinding: the page resolves evil.com -> 127.0.0.1 so the peer is loopback, but the browser
    // still sends the attacker Host. Loopback-peer trust must not short-circuit past that.
    shared = createSharedServer();
    const port = await listen(shared);
    const res = await get(port, STATUS_PATH, { host: 'evil.com' });
    expect(res.status).toBe(401);
  });

  it('rejects a request carrying a non-loopback Origin even from a loopback peer', async () => {
    shared = createSharedServer();
    const port = await listen(shared);
    const res = await get(port, STATUS_PATH, { origin: 'http://evil.com' });
    expect(res.status).toBe(401);
  });

  it('serves a loopback peer that sends a loopback Origin (a legit same-daemon page)', async () => {
    shared = createSharedServer();
    const port = await listen(shared);
    const res = await get(port, STATUS_PATH, { origin: `http://localhost:${String(port)}` });
    expect(res.status).toBe(200);
  });
});

/**
 * A no-op McpServer good enough to drive the SSE presence path. connect starts the transport so the
 * SSE response headers flush (the client GET resolves); close is a noop.
 */
function fakeMcpServer(): McpServer {
  return {
    connect: (transport: { start: () => Promise<void> }) => transport.start(),
    close: () => Promise.resolve(),
  } as unknown as McpServer;
}

/**
 * Open an SSE MCP connection and resolve once the response headers arrive. `agent: false` gives each
 * connection its own socket — SSE responses are long-lived, so pooling would serialize them.
 */
function openSse(port: number, path = MCP_SSE_PATH): Promise<http.ClientRequest> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, agent: false }, () => resolve(req));
    req.on('error', () => undefined); // destroy surfaces as ECONNRESET — expected, ignore
  });
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('attachAgentPresence — agent-independent MCP connection presence', () => {
  it('fires true when the first agent connects and false when the last disconnects', async () => {
    shared = createSharedServer();
    shared.attachMcp(fakeMcpServer);
    const events: boolean[] = [];
    shared.attachAgentPresence((connected) => events.push(connected));
    const port = await listen(shared);

    const req = await openSse(port);
    await tick();
    expect(events).toEqual([true]);

    req.destroy();
    await tick();
    await tick();
    expect(events).toEqual([true, false]);
  });

  it('fires true only once for a second concurrent agent, false only when the last leaves', async () => {
    shared = createSharedServer();
    shared.attachMcp(fakeMcpServer);
    const events: boolean[] = [];
    shared.attachAgentPresence((connected) => events.push(connected));
    const port = await listen(shared);

    const a = await openSse(port);
    const b = await openSse(port);
    await tick();
    expect(events).toEqual([true]); // second agent does not re-fire true

    a.destroy();
    await tick();
    await tick();
    expect(events).toEqual([true]); // one agent still attached — no false yet

    b.destroy();
    await tick();
    await tick();
    expect(events).toEqual([true, false]); // last agent gone → human's turn
  });
});

/** A newer agent announcing a contract this daemon does not speak. */
function newerAgentPath(): string {
  return `${MCP_SSE_PATH}?${PEER_VERSION_PARAM}=99.0.0&${PEER_CONTRACT_PARAM}=not-our-contract`;
}

/**
 * The skew sentence is built when the agent connects, from the pages already up (#1709).
 */
describe('SSE skew advice reads the connected page SDK versions', () => {
  it('pages on the daemon version: update the SDK, and do not restart', async () => {
    shared = createSharedServer();
    shared.attachPageSdkVersions(() => [SERVER_VERSION, SERVER_VERSION]);
    let skew: string | undefined;
    shared.attachMcp((peerSkew) => {
      skew = peerSkew;
      return fakeMcpServer();
    });
    const port = await listen(shared);
    const req = await openSse(port, newerAgentPath());
    expect(skew).toBeDefined();
    expect(skew).not.toMatch(/Run `reticle stop`/);
    expect(skew).toContain('@reticlehq/browser@99.0.0');
    req.destroy();
  });

  it('pages on the agent version: keep the restart', async () => {
    shared = createSharedServer();
    shared.attachPageSdkVersions(() => ['99.0.0']);
    let skew: string | undefined;
    shared.attachMcp((peerSkew) => {
      skew = peerSkew;
      return fakeMcpServer();
    });
    const port = await listen(shared);
    const req = await openSse(port, newerAgentPath());
    expect(skew).toMatch(/Run `reticle stop`/);
    req.destroy();
  });

  it('no pages: keep the restart', async () => {
    shared = createSharedServer();
    let skew: string | undefined;
    shared.attachMcp((peerSkew) => {
      skew = peerSkew;
      return fakeMcpServer();
    });
    const port = await listen(shared);
    const req = await openSse(port, newerAgentPath());
    expect(skew).toMatch(/Run `reticle stop`/);
    req.destroy();
  });
});

/**
 * `reticle drive` asks the daemon that already owns the port for a driveable session instead of
 * competing with it for the bind — see cli/drive/drive-attach.ts. This is the daemon's half of that.
 */
describe('POST /drive', () => {
  function post(
    port: number,
    path: string,
    body: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
        },
        (res) => {
          let received = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (received += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: received }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  /**
   * The daemon opens whatever this route is handed, in a browser it owns, so the scheme is part of
   * the request that has to be checked rather than part of the payload that gets passed through.
   *
   * The CORS defence above already keeps a WEB page off this route — a JSON content type forces a
   * preflight nobody opts into — so the caller here is a local process, which is a much weaker
   * threat. That is the reason this is a refusal and not an alarm. But `file:` reads the disk
   * through a browser context we opened, `data:` is a page we did not fetch from anywhere, and
   * `javascript:` is not a document at all. None of them is a thing `reticle drive` exists to do:
   * it drives a running web app, and nothing in the product passes it anything but http(s).
   */
  it('refuses a scheme that is not http(s), naming what it got', async () => {
    shared = createSharedServer();
    const seen: string[] = [];
    shared.attachDrive((url) => {
      seen.push(url);
      return Promise.resolve({ sessionId: 's1', ready: true });
    });
    const port = await listen(shared);

    for (const url of [
      'file:///etc/hosts',
      'data:text/html,<h1>hi</h1>',
      'javascript:void(0)',
      'ftp://example.com/x',
    ]) {
      const res = await post(port, DRIVE_PATH, JSON.stringify({ url }));
      expect(res.status, url).toBe(400);
      expect(res.body.toLowerCase(), 'the answer names the scheme it refused').toContain('scheme');
    }
    expect(seen, 'nothing reached the browser').toEqual([]);
  });

  it('still accepts http and https', async () => {
    shared = createSharedServer();
    const seen: string[] = [];
    shared.attachDrive((url) => {
      seen.push(url);
      return Promise.resolve({ sessionId: 's1', ready: true });
    });
    const port = await listen(shared);

    for (const url of ['http://localhost:5173/', 'https://example.com/app']) {
      const res = await post(port, DRIVE_PATH, JSON.stringify({ url }));
      expect(res.status, url).toBe(200);
    }
    expect(seen).toEqual(['http://localhost:5173/', 'https://example.com/app']);
  });

  it('hands the url to the attached provider and returns its session as JSON', async () => {
    shared = createSharedServer();
    const seen: string[] = [];
    shared.attachDrive((url) => {
      seen.push(url);
      return Promise.resolve({ sessionId: 'lease-1', ready: true });
    });
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({ url: 'http://localhost:5173' }));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ sessionId: 'lease-1', ready: true });
    expect(seen).toEqual(['http://localhost:5173']);
  });

  /**
   * `text/plain`, `application/x-www-form-urlencoded` and `multipart/form-data` are the three CORS
   * SIMPLE content types: a browser sends them cross-origin with NO preflight. Loopback origins are
   * authorized here by design, so without a content-type check any page on any localhost port could
   * guess our port and drive the browser to a URL it chose. Blocking the response afterwards does
   * not un-drive the browser, which is why this is refused before the body is read.
   */
  it.each([
    'text/plain',
    'text/plain;charset=UTF-8',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x',
  ])('refuses a %s POST and never drives', async (contentType) => {
    shared = createSharedServer();
    const seen: string[] = [];
    shared.attachDrive((url) => {
      seen.push(url);
      return Promise.resolve({ sessionId: 'lease-1', ready: true });
    });
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({ url: 'http://evil.example/' }), {
      'Content-Type': contentType,
    });
    expect(res.status).toBe(415);
    expect(seen, 'the browser must not have been driven').toEqual([]);
  });

  it('accepts application/json carrying a charset, which real clients send', async () => {
    shared = createSharedServer();
    shared.attachDrive(() => Promise.resolve({ sessionId: 'lease-1', ready: true }));
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({ url: 'http://localhost:5173' }), {
      'Content-Type': 'application/json; charset=utf-8',
    });
    expect(res.status).toBe(200);
  });

  it('answers a provider failure as an error field, not a dead socket', async () => {
    // The CLI reads `error` and prints it. A thrown handler that killed the response would leave
    // `drive` hanging on a request that can never answer — the failure mode this whole path exists
    // to remove, in a new place.
    shared = createSharedServer();
    shared.attachDrive(() => Promise.reject(new Error('could not open http://localhost:5173')));
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({ url: 'http://localhost:5173' }));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ error: 'could not open http://localhost:5173' });
  });

  it('rejects a request with no url', async () => {
    shared = createSharedServer();
    shared.attachDrive(() => Promise.resolve({ sessionId: 'never', ready: true }));
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({}));
    expect(res.status).toBe(400);
  });

  it('is 404 when no drive provider is attached, so an old CLI learns nothing is there', async () => {
    shared = createSharedServer();
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({ url: 'http://localhost:5173' }));
    expect(res.status).toBe(404);
  });

  it('carries the same trust tier as /status — a rebound Host is refused', async () => {
    shared = createSharedServer();
    shared.attachDrive(() => Promise.resolve({ sessionId: 'lease-1', ready: true }));
    const port = await listen(shared);
    const res = await post(port, DRIVE_PATH, JSON.stringify({ url: 'http://localhost:5173' }), {
      host: 'evil.com',
    });
    expect(res.status).toBe(401);
  });
});

/**
 * Reticle Desktop sends its own telemetry moments to the engine it bundles. The route takes JSON
 * only (a browser cannot send it without a preflight nobody opts into), from a loopback caller, and
 * answers 400 for a body the handler refuses, so a wrong sender learns it at once.
 */
describe('POST /desktop/event', () => {
  function post(
    port: number,
    body: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: DESKTOP_EVENT_PATH,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  it('hands the body to the attached handler: 202 when it took it, 400 when it refused', async () => {
    shared = createSharedServer();
    const seen: unknown[] = [];
    shared.attachDesktopEvents((body) => {
      seen.push(body);
      return 'desktop_opened' === (body as { event?: string }).event;
    });
    const port = await listen(shared);
    expect(await post(port, JSON.stringify({ event: 'desktop_opened', desktop: {} }))).toBe(202);
    expect(await post(port, JSON.stringify({ event: 'other' }))).toBe(400);
    expect(await post(port, 'not json')).toBe(400);
    expect(seen).toEqual([{ event: 'desktop_opened', desktop: {} }, { event: 'other' }]);
  });

  it('refuses a body that is not JSON, a rebound Host, and answers 404 with no handler', async () => {
    shared = createSharedServer();
    shared.attachDesktopEvents(() => true);
    const port = await listen(shared);
    expect(await post(port, '{}', { 'Content-Type': 'text/plain' })).toBe(415);
    expect(await post(port, '{}', { host: 'evil.com' })).toBe(401);
    await shared.close();
    shared = createSharedServer();
    const bare = await listen(shared);
    expect(await post(bare, '{}')).toBe(404);
  });
});

/**
 * A daemon that goes quietly is indistinguishable from one that died.
 *
 * The proxy on the other end of this stream sees the same clean socket end either way, so a
 * scheduled retirement and a crash under a live client were one row in the only metric that says
 * whether the agent's tools stay up. The daemon is the only party that knows which it is, and this
 * frame is it saying so. Nothing else in the product can supply the answer — which is why the
 * absence of this write is not visible anywhere downstream.
 */
describe('announceShutdown', () => {
  it('writes a shutdown frame to every open MCP stream before the sockets go', async () => {
    shared = createSharedServer();
    shared.attachMcp(fakeMcpServer);
    const port = await listen(shared);

    const frames: string[] = [];
    const req = await new Promise<http.ClientRequest>((resolve) => {
      const r = http.get({ host: '127.0.0.1', port, path: MCP_SSE_PATH, agent: false }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => frames.push(chunk));
        resolve(r);
      });
      r.on('error', () => undefined);
    });
    await tick();

    shared.announceShutdown();

    await vi.waitFor(() => expect(frames.join('')).toContain(`event: ${MCP_SHUTDOWN_EVENT}`));
    req.destroy();
  });

  /** Nothing attached is the shutdown path of a start that failed. It must not throw on the way out. */
  it('is a no-op when no agent is attached', () => {
    shared = createSharedServer();
    expect(() => shared?.announceShutdown()).not.toThrow();
  });
});

/**
 * A request target the URL parser refuses must not take the daemon down.
 *
 * `new URL(req.url, …)` sat at the top of the request handler, outside any try/catch, and Node's
 * HTTP parser happily accepts targets the WHATWG parser rejects. A sync throw in a `request`
 * listener is an uncaughtException, and the daemon's resilience handler answers those by exiting —
 * correctly, because a process in an undefined state should not keep serving. So one malformed line
 * on the socket ended the daemon, and with it every agent and every browser session attached to it,
 * whichever project they belonged to.
 *
 * It is unauthenticated by construction: the parse happens before the token check it feeds.
 */
describe('a request target the URL parser cannot read', () => {
  it('is answered, not fatal', async () => {
    shared = createSharedServer();
    const port = await listen(shared);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '//', method: 'GET' }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(400);
    // The proof the process survived: the very next request is served normally.
    expect((await get(port, STATUS_PATH)).status).toBe(200);
  });
});

/**
 * `reticle stop` sent a signal. On Windows a signal is TerminateProcess, so the shutdown path never
 * ran and the daemon sent no stop event. This route runs the normal shutdown path on every OS.
 */
describe('POST /shutdown', () => {
  const TOKEN = 'a-secret-pairing-token';
  function postShutdown(port: number, headers: http.OutgoingHttpHeaders = {}): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: SHUTDOWN_PATH, method: 'POST', headers },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('refuses a loopback caller with no token, although loopback is trusted elsewhere', async () => {
    shared = createSharedServer({ token: TOKEN });
    const asked = vi.fn();
    shared.attachShutdown(asked);
    const port = await listen(shared);
    expect(await postShutdown(port)).toBe(401);
    expect(await postShutdown(port, { authorization: 'Bearer wrong' })).toBe(401);
    expect(asked).not.toHaveBeenCalled();
  });

  it('refuses every caller when the daemon has no token to check', async () => {
    shared = createSharedServer();
    const asked = vi.fn();
    shared.attachShutdown(asked);
    const port = await listen(shared);
    expect(await postShutdown(port, { authorization: `Bearer ${TOKEN}` })).toBe(403);
    expect(asked).not.toHaveBeenCalled();
  });

  it('runs the shutdown path for a caller with the pairing token', async () => {
    shared = createSharedServer({ token: TOKEN });
    const asked = vi.fn();
    shared.attachShutdown(asked);
    const port = await listen(shared);
    expect(await postShutdown(port, { authorization: `Bearer ${TOKEN}` })).toBe(202);
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  });
});

// GET /events carries page addresses and step text from every realm, so it is shut as /shutdown is:
// a web page on any localhost port must not be able to read what an agent does.
describe('GET /events: the hook stream for the control panel', () => {
  const TOKEN = 'a-secret-pairing-token';
  function getEvents(port: number, headers: http.OutgoingHttpHeaders = {}): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: HOOK_STREAM_PATH, headers }, (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy();
      });
      req.on('error', reject);
    });
  }

  it('refuses a caller with no token or a wrong one, and every caller when there is no token', async () => {
    shared = createSharedServer({ token: TOKEN });
    const served = vi.fn();
    shared.attachEvents(served);
    let port = await listen(shared);
    expect(await getEvents(port)).toBe(401);
    expect(await getEvents(port, { authorization: 'Bearer wrong' })).toBe(401);
    expect(served).not.toHaveBeenCalled();
    await shared.close();
    shared = createSharedServer();
    shared.attachEvents(served);
    port = await listen(shared);
    expect(await getEvents(port, { authorization: `Bearer ${TOKEN}` })).toBe(403);
    expect(served).not.toHaveBeenCalled();
  });

  it('serves a caller with the pairing token', async () => {
    shared = createSharedServer({ token: TOKEN });
    shared.attachEvents((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end();
    });
    const port = await listen(shared);
    expect(await getEvents(port, { authorization: `Bearer ${TOKEN}` })).toBe(200);
  });
});

// POST /control carries what the person did on the panel (a pause, an answer). Shut as /shutdown,
// and JSON only as /drive: a page on another localhost port must not be able to pause an agent.
describe('POST /control: the control panel acts on a session', () => {
  const TOKEN = 'a-pairing-token-for-control';
  function post(
    port: number,
    body: string,
    headers: http.OutgoingHttpHeaders = {},
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: PANEL_CONTROL_PATH, method: 'POST', headers },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }
  const json = { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` };
  const pause = JSON.stringify({ control: { kind: 'pause' }, sessionId: 's1' });

  it('refuses no token, a wrong token, and a body that is not JSON', async () => {
    shared = createSharedServer({ token: TOKEN });
    const handled = vi.fn(() => ({ applied: true as const, sessionId: 's1' }));
    shared.attachControl(handled);
    const port = await listen(shared);
    expect((await post(port, pause, { 'content-type': 'application/json' })).status).toBe(401);
    expect(
      (await post(port, pause, { 'content-type': 'application/json', authorization: 'Bearer x' }))
        .status,
    ).toBe(401);
    expect(
      (await post(port, pause, { 'content-type': 'text/plain', authorization: `Bearer ${TOKEN}` }))
        .status,
    ).toBe(415);
    expect(handled).not.toHaveBeenCalled();
  });

  it('refuses a body that is not a control, and gives a good one to its handler', async () => {
    shared = createSharedServer({ token: TOKEN });
    const handled = vi.fn(() => ({ applied: true as const, sessionId: 's1' }));
    shared.attachControl(handled);
    const port = await listen(shared);
    expect((await post(port, JSON.stringify({ control: { kind: 'nope' } }), json)).status).toBe(
      400,
    );
    const ok = await post(port, pause, json);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ applied: true, sessionId: 's1' });
    expect(handled).toHaveBeenCalledWith({ control: { kind: 'pause' }, sessionId: 's1' });
  });

  it('says 409 when no session could take it', async () => {
    shared = createSharedServer({ token: TOKEN });
    shared.attachControl(() => ({ applied: false as const, reason: 'no session' }));
    const port = await listen(shared);
    expect((await post(port, pause, json)).status).toBe(409);
  });
});
