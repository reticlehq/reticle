import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RETICLE_WS_PATH, ReticleCommand, MessageKind, SessionState } from '@reticlehq/core';
import { MCP_SSE_PATH, PROXY_ID_PARAM } from '@reticlehq/core';
import { withDetachGrace } from './surface/agent-presence-grace.js';
import { createSharedServer, type SharedServer } from './surface/http-server.js';
import { Bridge } from './portal/bridge/bridge.js';

/**
 * End-to-end proof of the agent-independent presence chain through the REAL wiring: the agent's SSE
 * drops → SharedServer presence(false), and the run STAYS OPEN (founder decision for 4.0, 2026-12-02).
 * The HUD learns the agent left from the connected-agents list and says "Agent stopped answering"
 * after 30 s; it used to end every session here, which also took the run away from the person.
 * No mocks in the path: a real Bridge, a real Session, a real WebSocket browser stand-in.
 */

let shared: SharedServer | undefined;
let bridge: Bridge | undefined;
/** Every presence transition the stack reported, so a test can wait for one instead of guessing. */
let presence: boolean[] = [];
/** The proxy id each MCP server was built for, in order. */
let builtFor: (string | undefined)[] = [];

afterEach(async () => {
  await bridge?.close();
  await shared?.close();
  shared = undefined;
  bridge = undefined;
  presence = [];
  builtFor = [];
});

/**
 * Replicates the production wiring in index.ts (startDaemon), grace included. Returns the bound
 * port. The grace is a parameter so a test can make it short; production uses its core constant.
 */
async function startStack(graceMs = 0): Promise<number> {
  shared = createSharedServer();
  shared.attachMcp((_peerSkew, proxyId) => {
    builtFor.push(proxyId);
    return fakeMcpServer();
  });
  const srv = shared.httpServer;
  bridge = new Bridge({ port: 0, server: srv });
  shared.attachAgentPresence(
    withDetachGrace((connected) => {
      presence.push(connected);
    }, graceMs),
  );
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return (srv.address() as AddressInfo).port;
}

/** A no-op McpServer that starts its transport so the SSE response headers flush. */
function fakeMcpServer(): McpServer {
  return {
    connect: (transport: { start: () => Promise<void> }) => transport.start(),
    close: () => Promise.resolve(),
  } as unknown as McpServer;
}

/** Minimal browser SDK stand-in: HELLOs to register a session, records the commands it receives. */
class FakeBrowser {
  readonly received: { name: string; args: Record<string, unknown> }[] = [];
  readonly #ws: WebSocket;
  constructor(
    port: number,
    private readonly sessionId: string,
  ) {
    const host = '127.0.0.1';
    this.#ws = new WebSocket(`ws://${host}:${String(port)}${RETICLE_WS_PATH}`, {
      origin: 'http://localhost',
    });
  }
  open(): Promise<void> {
    return new Promise((resolve) => {
      this.#ws.on('open', () => {
        this.#ws.send(
          JSON.stringify({
            kind: MessageKind.HELLO,
            protocolVersion: 1,
            sessionId: this.sessionId,
            url: 'http://localhost:3000/checkout',
            title: 'Checkout',
            adapters: [],
            hasCapabilities: false,
          }),
        );
        this.#ws.on('message', (raw) => {
          const msg = JSON.parse((raw as Buffer).toString('utf8')) as Record<string, unknown>;
          if (msg['kind'] === MessageKind.COMMAND) {
            this.received.push({
              name: msg['name'] as string,
              args: (msg['args'] ?? {}) as Record<string, unknown>,
            });
          }
        });
        resolve();
      });
    });
  }
  close(): void {
    this.#ws.close();
  }
}

function openSse(port: number, proxyId?: string): Promise<http.ClientRequest> {
  const path =
    proxyId === undefined ? MCP_SSE_PATH : `${MCP_SSE_PATH}?${PROXY_ID_PARAM}=${proxyId}`;
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, agent: false }, () => resolve(req));
    req.on('error', () => undefined);
  });
}

/**
 * Wait until `condition` holds, polling, instead of sleeping a fixed number of milliseconds and
 * hoping.
 *
 * This file used to pause a flat 60ms between every step. Sixty milliseconds is a statement about the
 * machine, not about the system under test, so it passed on a developer laptop and failed on a loaded
 * CI runner — the flake mode this repo already knows about and writes down in CLAUDE.md.
 *
 * The specific failure: the pause after `openSse` was standing in for "the server has registered the
 * agent as present". When it had not, `agent.destroy()` produced no true->false transition, so
 * `endAllSessions` never ran, no PRESENTER command was pushed, and the assertion failed with the
 * uninformative `expected undefined to be defined`.
 *
 * A generous timeout costs nothing when the condition is already true, which is the normal case. It
 * is deliberately BELOW vitest's own 5s test timeout: at 5s vitest's timeout fired first and the
 * failure read `Test timed out in 5000ms`, which says nothing about which step never happened.
 */
async function waitFor(condition: () => boolean, what: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${String(timeoutMs)}ms waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * A fixed pause, used ONLY to assert that something did NOT happen. You cannot poll for the absence
 * of an event, so a negative check has to give the system a window to get it wrong in.
 */
const quietWindow = (ms = 250): Promise<void> => new Promise((r) => setTimeout(r, ms));

const hasPresenterNotice = (browser: FakeBrowser): boolean =>
  browser.received.some((c) => c.name === ReticleCommand.PRESENTER);

const sessionState = (id: string): string | undefined => bridge?.sessions.get?.(id)?.getState?.();

describe('agent presence (end to end)', () => {
  it('keeps the run open when the last agent disconnects: no ended notice, the session stays', async () => {
    const port = await startStack();
    const browser = new FakeBrowser(port, 'sess-presence');
    await browser.open();
    await waitFor(() => 1 === bridge?.sessions.count(), 'the browser session to register');

    const agent = await openSse(port);
    await waitFor(() => true === presence.at(-1), 'the agent SSE to register as present');
    agent.destroy();
    await waitFor(() => false === presence.at(-1), 'the agent to be counted gone');
    await quietWindow(); // negative check: give it a window to wrongly end the session

    expect(hasPresenterNotice(browser)).toBe(false);
    expect(sessionState('sess-presence')).toBe(SessionState.ACTIVE);
    browser.close();
  });

  it('counts the agents: present while one is still attached, gone after the last leaves', async () => {
    const port = await startStack();
    const browser = new FakeBrowser(port, 'sess-two-agents');
    await browser.open();
    await waitFor(() => 1 === bridge?.sessions.count(), 'the browser session to register');

    const a = await openSse(port);
    const b = await openSse(port);
    await waitFor(() => true === presence.at(-1), 'both agent SSEs to register as present');
    a.destroy();
    await quietWindow();
    expect(presence.at(-1)).toBe(true);

    b.destroy();
    await waitFor(() => false === presence.at(-1), 'the last agent to be counted gone');
    expect(hasPresenterNotice(browser)).toBe(false);
    browser.close();
  });

  /**
   * A proxy that reconnects is the same agent coming back. It closed one stream and opened another,
   * and that used to end the user's session: the agent's next call found "no connected session".
   */
  it('keeps the agent identity, and its presence, when the same proxy reconnects in the grace', async () => {
    const graceMs = 400;
    const proxyId = '6f1c2a4e-8b0d-4c3e-9a7f-1d2e3f4a5b6c';
    const port = await startStack(graceMs);
    const browser = new FakeBrowser(port, 'sess-reconnect');
    await browser.open();
    await waitFor(() => 1 === bridge?.sessions.count(), 'the browser session to register');

    const first = await openSse(port, proxyId);
    await waitFor(() => true === presence.at(-1), 'the agent SSE to register as present');
    first.destroy();
    const again = await openSse(port, proxyId);
    await quietWindow(graceMs * 2); // negative check: past the grace, nothing may have changed

    expect(presence).toEqual([true]);
    expect(builtFor).toEqual([proxyId, proxyId]);

    again.destroy(); // now it is really gone: counted gone after the grace, and the run stays
    await waitFor(() => false === presence.at(-1), 'the agent to be counted gone after the grace');
    expect(hasPresenterNotice(browser)).toBe(false);
    browser.close();
  });
});
