import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LOOPBACK_HOST,
  MCP_SSE_PATH,
  ReticleEnv,
  SHUTDOWN_PATH,
  STATUS_PATH,
} from '@reticlehq/core';
import { IPV6_LOOPBACK } from '@/command/daemon/binding/loopback-alias.js';
import { PortPresence } from '@/command/daemon/binding/port-presence.js';
import { fetchStatus } from '@/command/daemon/binding/daemon-status-probe.js';
import { probeDaemon } from '@/surface/mcp/proxy/proxy-daemon-probe.js';
import { endpointFor } from '@/command/cli/daemon-link/daemon-client.js';
import { requestShutdown } from '@/command/cli/cli-kill.js';
import { routeVerify, VerifyRoute } from '@/command/cli/cli-verify.js';

const TEST_PORT = 4477;
const TEST_TOKEN = 'secret-token';

describe('probeDaemon, fetchStatus, endpointFor, and requestShutdown with RETICLE_HOST', () => {
  const originalHost = process.env[ReticleEnv.HOST];
  let server: http.Server | undefined;

  afterEach(async () => {
    if (originalHost === undefined) {
      delete process.env[ReticleEnv.HOST];
    } else {
      process.env[ReticleEnv.HOST] = originalHost;
    }
    if (server !== undefined) {
      const toClose = server;
      server = undefined;
      await new Promise<void>((resolve) => toClose.close(() => resolve()));
    }
  });

  it('builds bracketed IPv6 SSE endpoint when RETICLE_HOST is ::1', () => {
    process.env[ReticleEnv.HOST] = IPV6_LOOPBACK;
    const url = endpointFor(TEST_PORT, TEST_TOKEN);
    expect(url.href).toBe(
      `http://[${IPV6_LOOPBACK}]:${String(TEST_PORT)}${MCP_SSE_PATH}?token=${TEST_TOKEN}`,
    );
  });

  it('defaults SSE endpoint to IPv4 loopback when RETICLE_HOST is unset', () => {
    delete process.env[ReticleEnv.HOST];
    const url = endpointFor(TEST_PORT, undefined);
    expect(url.href).toBe(`http://${LOOPBACK_HOST}:${String(TEST_PORT)}${MCP_SSE_PATH}`);
  });

  it('reaches a daemon bound to ::1 via probeDaemon, fetchStatus, and requestShutdown when RETICLE_HOST is ::1', async () => {
    server = http.createServer((req, res) => {
      if (req.url === STATUS_PATH) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ running: true, version: '4.3.0', sessions: [] }));
        return;
      }
      if (req.url === SHUTDOWN_PATH && 'POST' === req.method) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const bound = await new Promise<number | null>((resolve) => {
      server?.once('error', () => resolve(null));
      server?.listen(0, IPV6_LOOPBACK, () => {
        const addr = server?.address();
        resolve('object' === typeof addr && null !== addr ? addr.port : null);
      });
    });
    if (null === bound) {
      return;
    }

    process.env[ReticleEnv.HOST] = IPV6_LOOPBACK;
    expect(await probeDaemon(bound)).toBe(true);
    const status = await fetchStatus(bound);
    expect(status).toMatchObject({ running: true, version: '4.3.0' });
    expect(await requestShutdown(bound, TEST_TOKEN)).toBe(true);
  });
});

describe('verify agrees with serve on port ownership', () => {
  it('uses the resolved portState in the refusal message when provided', () => {
    const portState =
      'port 4477 is held by YOUR Reticle daemon (pid 12345), and it is not responding';
    const plan = routeVerify({
      hasPredicate: true,
      presence: PortPresence.FOREIGN,
      port: TEST_PORT,
      portState,
    });
    expect(plan.route).toBe(VerifyRoute.REFUSE);
    if (plan.route === VerifyRoute.REFUSE) {
      expect(plan.message).toContain(portState);
      expect(plan.message).not.toContain('not a Reticle daemon');
    }
  });
});
