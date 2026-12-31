/**
 * A lease opened with `root` (a chat drive, `reticle try`, `verify` from a linked folder) wrote its
 * runs, flows and screenshots into that root. Sync never sent them: it read only discovered,
 * registered and announced projects, and the claim lived only in memory. The claimed root is now one
 * of the roots sync considers, after the lease is released too.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReticleEnv } from '@reticlehq/core';

const launchCalls: unknown[] = [];
const connectCalls: string[] = [];

vi.mock('playwright', () => ({
  chromium: {
    launch: vi.fn((opts: unknown) => {
      launchCalls.push(opts);
      return Promise.resolve({
        isConnected: () => true,
        newContext: () => Promise.reject(new Error('not reached')),
        close: () => Promise.resolve(),
        on: () => {},
      });
    }),
    connectOverCDP: vi.fn((url: string) => {
      connectCalls.push(url);
      return Promise.resolve({
        isConnected: () => true,
        newContext: () => Promise.reject(new Error('stopped after connect')),
        close: () => Promise.resolve(),
        on: () => {},
      });
    }),
  },
}));

import { createBrowserPool, knownProjectRoots, resolveCdpUrl } from './start-wiring.js';
import { claimArtifactRoot, dropArtifactRootClaim } from './memory/project/root-claims.js';

const CLAIMED = '/work/claimed-shop/.reticle';

describe('knownProjectRoots', () => {
  it('includes a root a lease claimed, after the lease is released, once', () => {
    claimArtifactRoot('lease-a', CLAIMED);
    claimArtifactRoot('lease-b', CLAIMED);
    dropArtifactRootClaim('lease-a');
    dropArtifactRootClaim('lease-b');
    expect(knownProjectRoots().filter((root) => root === CLAIMED)).toEqual([CLAIMED]);
  });
});

describe('resolveCdpUrl (#2858)', () => {
  it('prefers options.cdpUrl, falls back to RETICLE_CDP_URL, and trims blanks', () => {
    expect(resolveCdpUrl({ cdpUrl: ' http://127.0.0.1:9333 ' }, {})).toBe('http://127.0.0.1:9333');
    expect(resolveCdpUrl({}, { [ReticleEnv.CDP_URL]: 'http://127.0.0.1:9222' })).toBe(
      'http://127.0.0.1:9222',
    );
    expect(resolveCdpUrl({ cdpUrl: '' }, { [ReticleEnv.CDP_URL]: 'http://127.0.0.1:9222' })).toBe(
      undefined,
    );
    expect(resolveCdpUrl({}, { [ReticleEnv.CDP_URL]: '   ' })).toBe(undefined);
  });

  it('returns undefined when driveUrl takes precedence', () => {
    expect(
      resolveCdpUrl(
        { driveUrl: 'http://localhost:3000', cdpUrl: 'http://127.0.0.1:9222' },
        { [ReticleEnv.CDP_URL]: 'http://127.0.0.1:9222' },
      ),
    ).toBe(undefined);
  });
});

describe('createBrowserPool with cdpUrl (#2858)', () => {
  beforeEach(() => {
    launchCalls.length = 0;
    connectCalls.length = 0;
  });

  it('attaches over CDP for both default and headed leases instead of launching Chromium', async () => {
    const pool = createBrowserPool(
      true,
      { url: 'ws://127.0.0.1:4400' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'http://127.0.0.1:9222',
    );
    await expect(pool.acquire('http://localhost:3000/')).rejects.toThrow('stopped after connect');
    await expect(pool.acquire('http://localhost:3000/', { headed: true })).rejects.toThrow(
      'stopped after connect',
    );
    expect(connectCalls).toEqual(['http://127.0.0.1:9222', 'http://127.0.0.1:9222']);
    expect(launchCalls).toHaveLength(0);
    await pool.shutdown();
  });
});
