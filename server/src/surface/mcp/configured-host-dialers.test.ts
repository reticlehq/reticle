/**
 * Every client of the daemon dials the host it was configured to bind.
 *
 * With `RETICLE_HOST=::1` the probe found the daemon, and the MCP proxy, `drive` and the `init`
 * hold then dialled `127.0.0.1`, where nothing listens. Driven over a real `::1` socket, because
 * the failure is an address and a stubbed `http` would accept any.
 */

import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRIVE_PATH, LOOPBACK_HOST, MCP_SSE_PATH, ReticleEnv, STATUS_PATH } from '@reticlehq/core';
import { mcpConnectionHint } from '@/command/cli/answers/mcp-connection-hint.js';
import { stopWedgedDaemon, wedgedPresence } from '@/command/cli/cli-kill.js';
import { requestDriveSession } from '@/command/cli/drive/drive-attach.js';
import { IPV6_LOOPBACK } from '@/command/daemon/binding/loopback-alias.js';
import { fetchStatus } from '@/command/daemon/binding/daemon-status-probe.js';
import { holdDaemon } from '@/command/setup/bringup/ensure-daemon.js';
import { createSharedServer } from '@/surface/http-server.js';
import { buildSessionUrl, startMcpProxy } from './mcp-proxy.js';
import { postToSession } from './proxy/mcp-post-transport.js';

const TEST_PORT = 4477;
const TOKEN = 'configured-host-token';
const HTTP_UNAUTHORIZED = 401;
const SESSION_PATH = '/session/configured-host';
const CLIENT_CALL = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`;

const cleanups: (() => Promise<void> | void)[] = [];

/** The port `server` got on `host`, or undefined on a machine that has no such address. */
async function listenOn(server: http.Server, host: string): Promise<number | undefined> {
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  );
  return new Promise((resolve) => {
    server.once('error', () => resolve(undefined));
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port));
  });
}

/** Run the MCP proxy on `port` with one client call waiting on its stdin. */
function proxyOneCall(port: number): void {
  vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'reticle-configured-host-')));
  const stdin = new PassThrough({ encoding: 'utf8' });
  const realStdin = process.stdin;
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  cleanups.push(() => {
    Object.defineProperty(process, 'stdin', { value: realStdin, configurable: true });
    stdin.destroy();
  });
  void startMcpProxy(port).catch(() => undefined);
  stdin.write(CLIENT_CALL);
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('clients of a daemon bound to RETICLE_HOST=::1', () => {
  const seen: string[] = [];
  const tokens: string[] = [];
  let port: number | undefined;

  beforeEach(async () => {
    seen.length = 0;
    tokens.length = 0;
    vi.stubEnv(ReticleEnv.HOST, IPV6_LOOPBACK);
    vi.stubEnv(ReticleEnv.TOKEN, TOKEN);
    const server = http.createServer((req, res) => {
      const path = req.url ?? '';
      seen.push(`${String(req.method)} ${path}`);
      if (req.headers.authorization !== undefined) {
        tokens.push(req.headers.authorization);
      }
      if ('GET' === req.method && path.startsWith(MCP_SSE_PATH)) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`event: endpoint\ndata: ${SESSION_PATH}\n\n`);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    // A machine with no IPv6 loopback cannot run these: the port stays unset and each one skips.
    port = await listenOn(server, IPV6_LOOPBACK);
  });

  it('the MCP proxy opens its stream and posts there', async (ctx) => {
    if (port === undefined) {
      return ctx.skip();
    }
    proxyOneCall(port);
    await vi.waitFor(() => expect(seen).toContain(`POST ${SESSION_PATH}`), { timeout: 5_000 });
  });

  it('`drive` sends its request there', async (ctx) => {
    if (port === undefined) {
      return ctx.skip();
    }
    await requestDriveSession(port, 'http://localhost:3000/');
    expect(seen).toContain(`POST ${DRIVE_PATH}`);
    expect(tokens, 'a loopback port may be a stranger and never needs the token').toEqual([]);
  });

  it('the `init` hold renews there', async (ctx) => {
    if (port === undefined) {
      return ctx.skip();
    }
    cleanups.push(holdDaemon(port));
    await vi.waitFor(() =>
      expect(seen.some((line) => line.startsWith(`GET ${STATUS_PATH}`))).toBe(true),
    );
  });

  it('the printed and the posted URLs bracket the address', () => {
    expect(mcpConnectionHint(TEST_PORT)).toContain(
      `http://[${IPV6_LOOPBACK}]:${String(TEST_PORT)}${MCP_SSE_PATH}`,
    );
    expect(buildSessionUrl(SESSION_PATH, TEST_PORT)).toBe(
      `http://[${IPV6_LOOPBACK}]:${String(TEST_PORT)}${SESSION_PATH}`,
    );
  });
});

/** This machine's own network address, where a client is not a loopback peer. */
const NETWORK_ADDRESS = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .find((address) => 'IPv4' === address.family && !address.internal)?.address;

describe.skipIf(NETWORK_ADDRESS === undefined)(
  'clients of a daemon bound to a network host',
  () => {
    const host = NETWORK_ADDRESS ?? '';
    const admitted: string[] = [];
    let port: number;

    beforeEach(async () => {
      admitted.length = 0;
      vi.stubEnv(ReticleEnv.HOST, host);
      vi.stubEnv(ReticleEnv.TOKEN, TOKEN);
      // The real server, because its token gate is what the clients have to pass.
      const shared = createSharedServer({ token: TOKEN });
      shared.attachStatus(() => ({ running: true, version: '0.0.0', sessions: [] }));
      shared.httpServer.prependListener('request', (req, res) => {
        res.once('finish', () => {
          if (HTTP_UNAUTHORIZED !== res.statusCode) {
            admitted.push(`${String(req.method)} ${String(req.url)}`);
          }
        });
      });
      const bound = await listenOn(shared.httpServer, host);
      if (bound === undefined) {
        throw new Error(`cannot listen on ${host}`);
      }
      port = bound;
    });

    const stopIfWedged = async (): Promise<number> => {
      let kills = 0;
      await stopWedgedDaemon(port, {
        presence: (statusTimeoutMs) => wedgedPresence(port, statusTimeoutMs),
        holder: () => ({ pid: process.pid, command: 'node', reticleDaemon: true }),
        kill: () => {
          kills += 1;
          return Promise.resolve(true);
        },
        wait: () => Promise.resolve(),
      });
      return kills;
    };

    it('the status probe is let in, so the daemon is not read as a stranger', async () => {
      expect(await fetchStatus(port)).toMatchObject({ running: true });
      expect(await stopIfWedged()).toBe(0);
    });

    it('a daemon that refuses our token is running, and is not stopped', async () => {
      vi.stubEnv(ReticleEnv.TOKEN, 'another-token');
      expect(await fetchStatus(port)).toBeUndefined();
      expect(await stopIfWedged()).toBe(0);
    });

    it('`drive` is let in', async () => {
      await requestDriveSession(port, 'http://localhost:3000/').catch(() => undefined);
      expect(admitted).toContain(`POST ${DRIVE_PATH}`);
    });
  },
);

describe.skipIf(NETWORK_ADDRESS === undefined)('the MCP proxy of a network-bound daemon', () => {
  it('shows the token on its stream and on its posts, and to no other host', async () => {
    const host = NETWORK_ADDRESS ?? '';
    const bearer = `Bearer ${TOKEN}`;
    const shown = new Map<string, string | undefined>();
    vi.stubEnv(ReticleEnv.HOST, host);
    vi.stubEnv(ReticleEnv.TOKEN, TOKEN);
    const answer: http.RequestListener = (req, res) => {
      const path = String(req.url);
      shown.set(`${String(req.method)} ${path.split('?')[0] ?? ''}`, req.headers.authorization);
      if ('GET' === req.method) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`event: endpoint\ndata: ${SESSION_PATH}\n\n`);
        return;
      }
      res.writeHead(202).end();
    };
    const port = await listenOn(http.createServer(answer), host);
    const strangerPort = await listenOn(http.createServer(answer), LOOPBACK_HOST);
    proxyOneCall(Number(port));
    await vi.waitFor(() => expect(shown.get(`POST ${SESSION_PATH}`)).toBe(bearer), {
      timeout: 5_000,
    });
    expect(shown.get(`GET ${MCP_SSE_PATH}`)).toBe(bearer);
    await postToSession(`http://${LOOPBACK_HOST}:${String(strangerPort)}/elsewhere`, '{}');
    expect(shown.has('POST /elsewhere')).toBe(true);
    expect(shown.get('POST /elsewhere')).toBeUndefined();
  });
});
