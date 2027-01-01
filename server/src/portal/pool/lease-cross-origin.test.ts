/**
 * A leased tab that follows a link to another origin keeps its session.
 *
 * Seen in production: the Harness drove `example.com` through `POST /drive`. The page followed the
 * "More information..." link to `www.iana.org`, the lease session disconnected, and the next step
 * failed with "no connected session with id 'lease-…', and no sessions are connected at all".
 *
 * Three things stopped the new document from coming back under the lease id:
 *
 *  1. Identity. The lease id lived in the `__reticle_session` URL param and in `sessionStorage` on
 *     the lease's own origin. The new origin has neither, so the reader connected under a new id.
 *  2. The bridge. It admits a loopback origin or an origin with a live nonce. The new origin is
 *     neither, so the dial was refused at the handshake.
 *  3. Local Network Access. Chromium lets a public page dial loopback only with a grant, and the
 *     lease granted it for its first origin only.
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
import { leaseFollowPolicy, zeroInstallLoader } from '@/start-wiring.js';
import { LOCAL_NETWORK_ACCESS, grantLocalNetworkOnNavigation } from './context-permissions.js';

const LEASE = 'lease-2347';
const TOKEN = 'machine-pairing-token';
const APP = 'http://localhost:5173';
const IANA = 'https://www.iana.org';
const OTHER = 'https://other.example.org';

/** The connect options the reader script passes to `connect()`. */
function connectArgsOf(script: string): Record<string, unknown> {
  const found = /__reticleInstance\.connect\((\{[^}]*\})\);/.exec(script);
  expect(found).not.toBeNull();
  return JSON.parse(found?.[1] ?? '{}') as Record<string, unknown>;
}

describe('the reader of a leased tab names the lease', () => {
  const reader = { url: 'ws://127.0.0.1:14455/reticle', token: TOKEN };

  it('connects under the lease id and project on every document, whatever its origin', () => {
    const load = zeroInstallLoader(reader, {
      mint: () => ({ nonce: 'nonce-for-example', expiresAt: 0 }),
    });
    const leaseUrl =
      `https://example.com/?${RETICLE_URL_PARAM.SESSION}=${LEASE}` +
      `&${RETICLE_URL_PARAM.PROJECT}=proj-1`;

    const args = connectArgsOf(load(leaseUrl) ?? '');

    expect(args['session']).toBe(LEASE);
    expect(args['projectId']).toBe('proj-1');
  });

  it('names no session for a page that carries no lease marker', () => {
    const load = zeroInstallLoader(reader);

    const args = connectArgsOf(load(`${APP}/`) ?? '');

    expect(args['session']).toBeUndefined();
  });
});

describe('the follow policy for a leased tab', () => {
  const pages = new Map<string, string>([[LEASE, `${IANA}/help/example-domains`]]);
  const follow = leaseFollowPolicy((id) => pages.get(id));

  it('lets the lease follow to the origin its own page is on now', () => {
    expect(follow({ sessionId: LEASE, to: IANA })).toBe(true);
  });

  it('refuses a page on another origin that claims the lease id', () => {
    expect(follow({ sessionId: LEASE, to: OTHER })).toBe(false);
  });

  it('refuses a session that is not a lease', () => {
    expect(follow({ sessionId: 'tab-1', to: IANA })).toBe(false);
  });
});

describe('the bridge with the lease follow policy', () => {
  const bridges: Bridge[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.terminate();
    }
    await Promise.all(bridges.splice(0).map((bridge) => bridge.close()));
  });

  function hello(sessionId: string, url: string): string {
    return JSON.stringify({
      kind: MessageKind.HELLO,
      protocolVersion: RETICLE_PROTOCOL_VERSION,
      sessionId,
      url,
      title: 'Lease follow test',
      adapters: [],
      token: TOKEN,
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

  it('keeps the lease id drivable after the page moves to another origin, and no other tab takes it', async () => {
    let leasePage = `${APP}/`;
    const bridge = new Bridge({
      port: 0,
      token: TOKEN,
      allowedOrigins: [APP],
      followNavigation: leaseFollowPolicy((id) => (id === LEASE ? leasePage : undefined)),
    });
    bridges.push(bridge);
    const port = await bridge.ready;

    const first = await openSocket(port, APP);
    first.send(hello(LEASE, `${APP}/?${RETICLE_URL_PARAM.SESSION}=${LEASE}`));
    await until(() => bridge.sessions.get(LEASE) !== undefined);
    const gone = new Promise((resolve) => first.once('close', resolve));
    first.close();
    await gone;
    await until(() => bridge.sessions.get(LEASE) === undefined);

    // The leased page follows a link. Its new document dials from the new origin.
    leasePage = `${IANA}/help/example-domains`;
    const next = await openSocket(port, IANA);
    next.send(hello(LEASE, leasePage));
    await until(() => bridge.sessions.get(LEASE)?.url === leasePage);

    // A page on an origin the lease is not on claims the lease id: it is refused.
    const intruder = await openSocket(port, OTHER);
    const refused = new Promise<number>((resolve) => intruder.once('close', resolve));
    intruder.send(hello(LEASE, `${OTHER}/`));
    expect(await refused).toBe(1008);
    expect(bridge.sessions.get(LEASE)?.url).toBe(leasePage);
  });
});

describe('Local Network Access follows the leased tab', () => {
  interface FakeRequest {
    isNavigationRequest(): boolean;
    frame(): unknown;
    url(): string;
  }

  function fakePage(): {
    page: Parameters<typeof grantLocalNetworkOnNavigation>[0];
    send: (r: FakeRequest) => void;
    main: unknown;
  } {
    const main = {};
    const listeners: ((r: FakeRequest) => void)[] = [];
    return {
      main,
      page: {
        mainFrame: () => main,
        on: (_event, listener) => {
          listeners.push(listener);
        },
      },
      send: (r) => {
        for (const listener of listeners) {
          listener(r);
        }
      },
    };
  }

  const request = (url: string, frame: unknown, navigation = true): FakeRequest => ({
    isNavigationRequest: () => navigation,
    frame: () => frame,
    url: () => url,
  });

  it('grants it for each public origin the top frame navigates to, and nothing else', async () => {
    const granted: { permissions: string[]; origin: string | undefined }[] = [];
    const { page, send, main } = fakePage();
    grantLocalNetworkOnNavigation(page, {
      grantPermissions: (permissions, opts) => {
        granted.push({ permissions, origin: opts?.origin });
        return Promise.resolve();
      },
    });

    send(request(`${IANA}/help/example-domains`, main));
    send(request(`${APP}/`, main));
    send(request(`${OTHER}/frame`, {}));
    send(request(`${OTHER}/data.json`, main, false));
    await Promise.resolve();

    expect(granted).toEqual([{ permissions: [LOCAL_NETWORK_ACCESS], origin: IANA }]);
  });
});
