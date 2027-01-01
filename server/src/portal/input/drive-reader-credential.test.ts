/**
 * A `--drive` tab never gives the machine's pairing token to a page on another origin.
 *
 * The defect: `resolveRealInput` gave the launched provider `zeroInstallLoader(reader)` with no
 * minter. The reader script then carried the pairing token, and the provider installs it as an init
 * script, so it runs in every later document of the driven tab. When the tab went to a third-party
 * site, that page held the token, which admits a WebSocket to the whole daemon.
 *
 * The drive's reader now carries a credential for the drive's own session id. The bridge admits it
 * only under that id, and the drive revokes it when it ends.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { MessageKind, RETICLE_PROTOCOL_VERSION, RETICLE_WS_PATH } from '@reticlehq/core';
import { Bridge } from '@/portal/bridge/bridge.js';
import { resolveRealInput } from '@/start-wiring.js';
import type { OwnedRealInputProvider } from './real-input.js';

const TOKEN = 'machine-pairing-token';
const APP = 'http://localhost:5173';

/** The connect options the reader script passes to `connect()`. */
function connectArgsOf(script: string): Record<string, unknown> {
  const found = /__reticleInstance\.connect\((\{[^}]*\})\);/.exec(script);
  expect(found).not.toBeNull();
  return JSON.parse(found?.[1] ?? '{}') as Record<string, unknown>;
}

describe('the reader of a --drive tab', () => {
  const bridges: Bridge[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.terminate();
    }
    await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
  });

  function hello(sessionId: string, token: unknown): string {
    return JSON.stringify({
      kind: MessageKind.HELLO,
      protocolVersion: RETICLE_PROTOCOL_VERSION,
      sessionId,
      url: `${APP}/`,
      title: 'Drive credential test',
      adapters: [],
      token,
    });
  }

  function openSocket(port: number): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${RETICLE_WS_PATH}`, {
        origin: APP,
      });
      sockets.push(socket);
      socket.once('open', () => resolve(socket));
      socket.once('error', reject);
    });
  }

  async function until(condition: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !condition(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(condition()).toBe(true);
  }

  async function refused(port: number, sessionId: string, token: unknown): Promise<number> {
    const socket = await openSocket(port);
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    socket.send(hello(sessionId, token));
    return closed;
  }

  /** A real bridge, a drive resolved against it, and the reader script the drive tab installs. */
  async function drive(): Promise<{
    bridge: Bridge;
    port: number;
    script: string;
    end: () => Promise<void>;
  }> {
    const bridge = new Bridge({ port: 0, token: TOKEN });
    bridges.push(bridge);
    const port = await bridge.ready;
    let loader: (() => string | undefined) | undefined;
    const provider = {
      navigate: () => Promise.resolve(),
      dispose: () => Promise.resolve(),
    } as unknown as OwnedRealInputProvider;
    const { owned } = await resolveRealInput(
      {
        driveUrl: `${APP}/`,
        realInputFactory: (_opts, script) => {
          loader = script;
          return provider;
        },
      },
      () => Promise.resolve(),
      undefined,
      { url: `ws://127.0.0.1:${String(port)}${RETICLE_WS_PATH}`, token: TOKEN },
      bridge.nonces,
    );
    return {
      bridge,
      port,
      script: loader?.() ?? '',
      end: () => owned?.dispose() ?? Promise.resolve(),
    };
  }

  it('never holds the pairing token, and still connects under its own session id', async () => {
    const { bridge, port, script } = await drive();

    expect(script.includes(TOKEN)).toBe(false);
    const args = connectArgsOf(script);
    const session = String(args['session']);
    const socket = await openSocket(port);
    socket.send(hello(session, args['token']));
    await until(() => bridge.sessions.get(session) !== undefined);
  });

  it('refuses the drive credential under another session id', async () => {
    const { bridge, port, script } = await drive();

    expect(await refused(port, 'tab-intruder', connectArgsOf(script)['token'])).toBe(1008);
    expect(bridge.sessions.get('tab-intruder')).toBeUndefined();
  });

  it('refuses the drive credential after the drive ends', async () => {
    const { bridge, port, script, end } = await drive();
    const args = connectArgsOf(script);

    await end();

    expect(await refused(port, String(args['session']), args['token'])).toBe(1008);
    expect(bridge.sessions.get(String(args['session']))).toBeUndefined();
  });
});
