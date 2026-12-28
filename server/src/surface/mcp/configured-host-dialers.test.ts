/**
 * Every client of the daemon dials the host it was configured to bind.
 *
 * With `RETICLE_HOST=::1` the probe found the daemon, and the MCP proxy, `drive` and the `init`
 * hold then dialled `127.0.0.1`, where nothing listens. Driven over a real `::1` socket, because
 * the failure is an address and a stubbed `http` would accept any.
 */

import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRIVE_PATH, MCP_SSE_PATH, ReticleEnv, STATUS_PATH } from '@reticlehq/core';
import { mcpConnectionHint } from '@/command/cli/answers/mcp-connection-hint.js';
import { requestDriveSession } from '@/command/cli/drive/drive-attach.js';
import { IPV6_LOOPBACK } from '@/command/daemon/binding/loopback-alias.js';
import { holdDaemon } from '@/command/setup/bringup/ensure-daemon.js';
import { buildSessionUrl, startMcpProxy } from './mcp-proxy.js';

const TEST_PORT = 4477;
const SESSION_PATH = '/session/configured-host';
const CLIENT_CALL = `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`;

describe('clients of a daemon bound to RETICLE_HOST=::1', () => {
  const seen: string[] = [];
  const cleanups: (() => Promise<void> | void)[] = [];
  let port: number | undefined;

  beforeEach(async () => {
    vi.stubEnv(ReticleEnv.HOST, IPV6_LOOPBACK);
    const server = http.createServer((req, res) => {
      const path = req.url ?? '';
      seen.push(`${String(req.method)} ${path}`);
      if ('GET' === req.method && path.startsWith(MCP_SSE_PATH)) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`event: endpoint\ndata: ${SESSION_PATH}\n\n`);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    // A machine with no IPv6 loopback cannot run these: the port stays unset and each one skips.
    port = await new Promise<number | undefined>((resolve) => {
      server.once('error', () => resolve(undefined));
      server.listen(0, IPV6_LOOPBACK, () => resolve((server.address() as AddressInfo).port));
    });
    cleanups.push(
      () =>
        new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        }),
    );
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
    seen.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('the MCP proxy opens its stream and posts there', async (ctx) => {
    if (port === undefined) {
      return ctx.skip();
    }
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
    await vi.waitFor(() => expect(seen).toContain(`POST ${SESSION_PATH}`), { timeout: 5_000 });
  });

  it('`drive` sends its request there', async (ctx) => {
    if (port === undefined) {
      return ctx.skip();
    }
    await requestDriveSession(port, 'http://localhost:3000/');
    expect(seen).toContain(`POST ${DRIVE_PATH}`);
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
