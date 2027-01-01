/**
 * A leased tab never gives the machine's pairing token to a page on another origin.
 *
 * The defect: the pool builds the reader script once for each lease, from the lease's first url.
 * The tab runs that script as an init script in every later document. A lease that started on
 * loopback put the pairing token in the script. When the tab followed a link to a third-party
 * origin, that page ran the script and held the token, which admits a WebSocket to the whole
 * daemon. The lease follows other origins now, so this was the normal case, not a rare one.
 *
 * The reader of a leased tab now carries a credential for that one lease. The daemon mints it at
 * acquire for the lease id, and revokes it at release. The bridge admits it only under the lease id,
 * and on a new origin only when the pool's own page for the lease is on that origin.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  MessageKind,
  RETICLE_PROTOCOL_VERSION,
  RETICLE_URL_PARAM,
  RETICLE_WS_PATH,
} from '@reticlehq/core';
import { Bridge } from '@/portal/bridge/bridge.js';
import { leaseFollowPolicy, revokeLeaseCredential, zeroInstallLoader } from '@/start-wiring.js';
import { BrowserPool } from './browser-pool.js';
import type { Launcher, PooledPage } from './browser-pool.js';

const LEASE = 'lease-cred-1';
const TOKEN = 'machine-pairing-token';
const APP = 'http://localhost:5173';
const IANA = 'https://www.iana.org';
const OTHER = 'https://other.example.org';
const LEASE_URL = `${APP}/?${RETICLE_URL_PARAM.SESSION}=${LEASE}`;

/** The connect options the reader script passes to `connect()`. */
function connectArgsOf(script: string): Record<string, unknown> {
  const found = /__reticleInstance\.connect\((\{[^}]*\})\);/.exec(script);
  expect(found).not.toBeNull();
  return JSON.parse(found?.[1] ?? '{}') as Record<string, unknown>;
}

/** A launcher whose one page records each script the pool evaluates in it and installs for it. */
function recordingLauncher(scripts: string[], pageUrl: () => string): Launcher {
  const page = {
    goto: () => Promise.resolve(),
    close: () => Promise.resolve(),
    onCrash: () => undefined,
    url: pageUrl,
    evaluate: (script: string) => {
      scripts.push(script);
      return Promise.resolve(undefined);
    },
    addInitScript: (script: string) => {
      scripts.push(script);
      return Promise.resolve({ dispose: () => Promise.resolve() });
    },
  } as unknown as PooledPage;
  return () =>
    Promise.resolve({
      newContext: () =>
        Promise.resolve({
          newPage: () => Promise.resolve(page),
          close: () => Promise.resolve(),
        }),
      close: () => Promise.resolve(),
      onDisconnected: (): void => undefined,
      isConnected: (): boolean => true,
    });
}

describe('the reader script of a leased tab', () => {
  const reader = { url: 'ws://127.0.0.1:14455/reticle', token: TOKEN };

  it('never holds the pairing token, also when the lease started on loopback', () => {
    const minted: unknown[] = [];
    const load = zeroInstallLoader(reader, {
      mint: (options) => {
        minted.push(options);
        return { nonce: 'lease-credential', expiresAt: 0 };
      },
    });

    // The tab runs this one script in every document, also on www.iana.org after a link.
    const script = load(LEASE_URL) ?? '';

    expect(script.includes(TOKEN)).toBe(false);
    expect(connectArgsOf(script)['token']).toBe('lease-credential');
    expect(minted).toEqual([{ session: LEASE }]);
  });

  it('binds the credential of a lease off loopback to its origin and to the lease', () => {
    const minted: unknown[] = [];
    const load = zeroInstallLoader(reader, {
      mint: (options) => {
        minted.push(options);
        return { nonce: 'lease-credential', expiresAt: 0 };
      },
    });

    const script = load(`${IANA}/?${RETICLE_URL_PARAM.SESSION}=${LEASE}`) ?? '';

    expect(script.includes(TOKEN)).toBe(false);
    expect(minted).toEqual([{ origin: IANA, session: LEASE }]);
  });

  it('gives a lease off loopback no credential when this daemon cannot mint one', () => {
    const script =
      zeroInstallLoader(reader)(`${IANA}/?${RETICLE_URL_PARAM.SESSION}=${LEASE}`) ?? '';

    expect(script.includes(TOKEN)).toBe(false);
    expect(connectArgsOf(script)['token']).toBeUndefined();
  });

  it('keeps the pairing token for a loopback page that is not a lease', () => {
    const load = zeroInstallLoader(reader, {
      mint: () => ({ nonce: 'unused', expiresAt: 0 }),
    });

    expect(connectArgsOf(load(`${APP}/`) ?? '')['token']).toBe(TOKEN);
  });
});

describe('the bridge and the lease credential', () => {
  const bridges: Bridge[] = [];
  const sockets: WebSocket[] = [];
  const pools: BrowserPool[] = [];

  afterEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.terminate();
    }
    await Promise.all(pools.splice(0).map((pool) => pool.shutdown()));
    await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
  });

  function hello(sessionId: string, url: string, token: unknown): string {
    return JSON.stringify({
      kind: MessageKind.HELLO,
      protocolVersion: RETICLE_PROTOCOL_VERSION,
      sessionId,
      url,
      title: 'Lease credential test',
      adapters: [],
      token,
    });
  }

  function openSocket(port: number, origin: string): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${RETICLE_WS_PATH}`, { origin });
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

  /** Send a HELLO that the bridge must refuse. Resolves with the close code. */
  async function refusedHello(
    port: number,
    origin: string,
    sessionId: string,
    url: string,
    token: unknown,
  ): Promise<number> {
    const socket = await openSocket(port, origin);
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    socket.send(hello(sessionId, url, token));
    return closed;
  }

  /** A real bridge, a pool that mints from it, and the credential the lease's reader carries. */
  async function leaseWithReader(): Promise<{
    bridge: Bridge;
    port: number;
    pool: BrowserPool;
    credential: unknown;
    movePage: (url: string) => void;
  }> {
    let leasePage = LEASE_URL;
    // Set once the pool exists, below, as the daemon does.
    const held: { pool?: BrowserPool } = {};
    const bridge = new Bridge({
      port: 0,
      token: TOKEN,
      followNavigation: leaseFollowPolicy((id) => held.pool?.leasePageUrl(id)),
    });
    bridges.push(bridge);
    const port = await bridge.ready;
    const scripts: string[] = [];
    const reader = { url: `ws://127.0.0.1:${String(port)}${RETICLE_WS_PATH}`, token: TOKEN };
    const pool = new BrowserPool(
      recordingLauncher(scripts, () => leasePage),
      {
        maxContexts: 1,
        genSessionId: () => LEASE,
        zeroInstallScript: zeroInstallLoader(reader, bridge.nonces),
        onLeaseClosed: revokeLeaseCredential(bridge.nonces),
      },
    );
    held.pool = pool;
    pools.push(pool);
    const lease = await pool.acquire(LEASE_URL, { sessionId: LEASE });
    expect(await lease.injectReader?.()).toBe(true);
    const script = scripts.at(-1) ?? '';
    expect(script.includes(TOKEN)).toBe(false);
    return {
      bridge,
      port,
      pool,
      credential: connectArgsOf(script)['token'],
      movePage: (url) => {
        leasePage = url;
      },
    };
  }

  it('admits the lease on loopback, keeps its id on the new origin, and refuses another origin', async () => {
    const { bridge, port, credential, movePage } = await leaseWithReader();

    const first = await openSocket(port, APP);
    first.send(hello(LEASE, LEASE_URL, credential));
    await until(() => bridge.sessions.get(LEASE) !== undefined);
    const gone = new Promise((resolve) => first.once('close', resolve));
    first.close();
    await gone;
    await until(() => bridge.sessions.get(LEASE) === undefined);

    // The leased page follows a link. Its new document dials from the new origin.
    const next = `${IANA}/help/example-domains`;
    movePage(next);
    const followed = await openSocket(port, IANA);
    followed.send(hello(LEASE, next, credential));
    await until(() => bridge.sessions.get(LEASE)?.url === next);

    // A page on an origin the pool page is not on presents the same credential: refused.
    expect(await refusedHello(port, OTHER, LEASE, `${OTHER}/`, credential)).toBe(1008);
    expect(bridge.sessions.get(LEASE)?.url).toBe(next);
  });

  it('refuses the lease credential under another session id', async () => {
    const { bridge, port, credential } = await leaseWithReader();

    expect(await refusedHello(port, APP, 'tab-intruder', `${APP}/`, credential)).toBe(1008);
    expect(bridge.sessions.get('tab-intruder')).toBeUndefined();
  });

  it('refuses the lease credential after the lease is released', async () => {
    const { bridge, port, pool, credential } = await leaseWithReader();

    await pool.release(LEASE);

    expect(await refusedHello(port, APP, LEASE, LEASE_URL, credential)).toBe(1008);
    expect(bridge.sessions.get(LEASE)).toBeUndefined();
  });

  it('still admits a loopback page of the app with the pairing token', async () => {
    const { bridge, port } = await leaseWithReader();

    const app = await openSocket(port, APP);
    app.send(hello('tab-app', `${APP}/`, TOKEN));
    await until(() => bridge.sessions.get('tab-app') !== undefined);
  });
});
