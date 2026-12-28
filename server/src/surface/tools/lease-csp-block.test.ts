/** A lease blames the page CSP only when the policy stops the socket (#1532). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LeaseNotReadyReason, RETICLE_DEFAULT_PORT } from '@reticlehq/core';
import { LEASE_ACQUIRE_TOOL } from './lease-tools.js';
import type { ToolDeps } from './tool-kit.js';

const URL_LEASED = 'http://localhost:3000/';
const PORT = String(RETICLE_DEFAULT_PORT);
const NONCE_SCRIPT = "script-src 'self' 'nonce-abc'";
const BLOCKS_BRIDGE = `${NONCE_SCRIPT}; connect-src 'self'`;
const ALLOWS_BRIDGE = `${BLOCKS_BRIDGE} ws://localhost:${PORT} ws://127.0.0.1:${PORT}`;
const CSP_SENTENCE = 'Content-Security-Policy blocks the connection';
const REFUSAL = 'the pairing token does not match';

/** Acquire a page that serves `policy` and does not connect. The bridge refused a dial of `page`. */
async function acquire(policy: string, page?: { url?: string }) {
  vi.stubGlobal('fetch', () =>
    Promise.resolve(new Response('', { headers: { 'content-security-policy': policy } })),
  );
  let clock = 0;
  const deps = {
    now: () => (clock += 1_000),
    sessions: {
      get: () => undefined,
      all: () => [],
      lastClosure: () => (page === undefined ? undefined : { at: Infinity, reason: REFUSAL, page }),
    },
    pool: {
      acquire: (url: string, opts: { sessionId: string }) =>
        Promise.resolve({ sessionId: opts.sessionId, url, release: () => Promise.resolve() }),
      activeCount: () => 1,
      queuedCount: () => 0,
      leaseTtlMs: () => 300_000,
      leaseIdOnOrigin: () => undefined,
    },
  } as unknown as ToolDeps;
  return (await LEASE_ACQUIRE_TOOL.handler(deps, {
    url: URL_LEASED,
    timeout_ms: 0,
  })) as { notReadyReason?: string; hint?: string };
}

describe('the page CSP in the hint of a lease that did not connect', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { name: 'allows the bridge', policy: ALLOWS_BRIDGE, blamed: false },
    { name: 'blocks the bridge', policy: BLOCKS_BRIDGE, blamed: true },
  ])('blames a policy with a script nonce only for connect-src: $name', async (c) => {
    const result = await acquire(c.policy);

    expect(result.notReadyReason).toBe(LeaseNotReadyReason.SDK_NEVER_DIALLED);
    expect(result.hint?.includes(CSP_SENTENCE)).toBe(c.blamed);
  });

  it.each([
    { name: 'this page', page: { url: `${URL_LEASED}login` }, refused: true },
    { name: 'a page of another app', page: { url: 'http://localhost:9999/' }, refused: false },
    { name: 'a page that gave no URL', page: {}, refused: false },
  ])('puts a refusal before a CSP block only for a dial of this page: $name', async (c) => {
    const result = await acquire(BLOCKS_BRIDGE, c.page);

    expect(result.notReadyReason).toBe(
      c.refused ? LeaseNotReadyReason.SDK_DIAL_REFUSED : LeaseNotReadyReason.SDK_NEVER_DIALLED,
    );
    expect(result.hint?.includes(REFUSAL)).toBe(c.refused);
    expect(result.hint?.includes(CSP_SENTENCE)).toBe(!c.refused);
  });
});
