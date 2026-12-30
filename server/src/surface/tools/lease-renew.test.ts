/**
 * Lease renewal and per-lease lifetime (#2316): an agent can request a longer lifetime at acquire
 * within the pool cap, and renew an active lease before it expires so a long journey (such as a
 * sign-in with a one-time code) does not lose its tab mid-flow.
 */

import { describe, expect, it } from 'vitest';
import { ReticleTool } from '@reticlehq/core';
import {
  BrowserPool,
  MAX_LEASE_TTL_MS,
  type Launcher,
  type PooledBrowser,
  type PooledContext,
  type PooledPage,
} from '@/portal/pool/browser-pool.js';
import type { Session } from '@/portal/session/session.js';
import { LEASE_TOOLS } from './lease-tools.js';
import { keptLeaseAnswer } from './lease-hint.js';
import { HeldLeaseReload } from './lease-readiness.js';
import { TOOLS } from './tools.js';
import type { ToolDeps } from './tool-kit.js';

function fakeLauncher(): Launcher {
  const page = (): PooledPage => ({
    goto: () => Promise.resolve(undefined),
    close: () => Promise.resolve(),
    onCrash: () => undefined,
  });
  const context = (): PooledContext => ({
    newPage: () => Promise.resolve(page()),
    close: () => Promise.resolve(),
  });
  const browser: PooledBrowser = {
    newContext: () => Promise.resolve(context()),
    close: () => Promise.resolve(),
    isConnected: () => true,
    onDisconnected: () => undefined,
  };
  return () => Promise.resolve(browser);
}

function counterIds(): () => string {
  let n = 0;
  return () => `lease-${String((n += 1))}`;
}

function leaseTool(
  name: string,
): (deps: ToolDeps, args: Record<string, unknown>) => Promise<unknown> {
  const def = LEASE_TOOLS.find((t) => t.name === name);
  if (def === undefined) {
    throw new Error(`missing lease tool ${name}`);
  }
  return (deps, args) => def.handler(deps, args);
}

function makeDeps(pool: BrowserPool, attachId = 'agent-a', now = (): number => 1_000): ToolDeps {
  const registered = new Map<string, Session>();
  const fakeSession = (id: string, url: string): Session =>
    ({
      id,
      url,
      isEnded: () => false,
      command: () => Promise.resolve({ ok: true, result: { ok: true } }),
    }) as unknown as Session;
  const sessions = {
    get: (id: string) => registered.get(id),
    all: () => [...registered.values()],
    lastClosure: () => undefined,
  };
  return {
    sessions: sessions as unknown as ToolDeps['sessions'],
    pool,
    attachId,
    now,
    // Helper attached for tests below to simulate an SDK dialling in for a leased tab.
    ...({
      registerSession: (id: string, url: string) => {
        registered.set(id, fakeSession(id, url));
      },
    } as Record<string, unknown>),
  } as unknown as ToolDeps;
}

describe('BrowserPool per-lease TTL and renewal (#2316)', () => {
  it('keeps a short-lived lease alive past its first lifetime after renew()', async () => {
    let clock = 1_000;
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 2,
      genSessionId: counterIds(),
      now: () => clock,
      leaseTtlMs: 1_000,
    });

    const lease = await pool.acquire('http://localhost:3000/', { ttlMs: 500 });
    expect(pool.leaseTtlMs(lease.sessionId)).toBe(500);

    // Advance near the end of the first lifetime and renew.
    clock += 400;
    const renewed = pool.renew(lease.sessionId);
    expect(renewed).toEqual({ ttlMs: 500, expiresInMs: 500 });

    // Past the first lifetime (t=1800, 800ms since acquire) but within the renewed window (400ms since renew).
    clock += 400;
    expect(await pool.sweepExpired()).toEqual([]);
    expect(pool.activeCount()).toBe(1);

    // Past the renewed window (t=2000, 600ms since renew): now reclaimed.
    clock += 200;
    expect(await pool.sweepExpired()).toEqual([lease.sessionId]);
    expect(pool.activeCount()).toBe(0);
  });

  it('honours a longer per-lease lifetime requested at acquire within the cap', async () => {
    let clock = 0;
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 2,
      genSessionId: counterIds(),
      now: () => clock,
      leaseTtlMs: 1_000,
    });

    const defaultLease = await pool.acquire('http://localhost:3000/short');
    const longLease = await pool.acquire('http://localhost:3000/long', { ttlMs: 4_000 });
    expect(pool.leaseTtlMs(defaultLease.sessionId)).toBe(1_000);
    expect(pool.leaseTtlMs(longLease.sessionId)).toBe(4_000);

    clock = 2_000;
    expect(await pool.sweepExpired()).toEqual([defaultLease.sessionId]);
    expect(pool.leasedSessionIds()).toEqual([longLease.sessionId]);

    clock = 4_500;
    expect(await pool.sweepExpired()).toEqual([longLease.sessionId]);
  });

  it('renews a lease addressed by its registered alias and updates its lifetime', async () => {
    let clock = 0;
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 2,
      genSessionId: counterIds(),
      now: () => clock,
      leaseTtlMs: 1_000,
    });

    const lease = await pool.acquire('http://localhost:3000/');
    pool.alias('app-named-session', lease.sessionId);

    clock = 800;
    expect(pool.renew('app-named-session', 3_000)).toEqual({ ttlMs: 3_000, expiresInMs: 3_000 });
    expect(pool.leaseTtlMs('app-named-session')).toBe(3_000);

    clock = 3_500;
    expect(await pool.sweepExpired()).toEqual([]);
  });

  it('refuses a lifetime above the cap or non-positive without claiming a slot', async () => {
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 1,
      genSessionId: counterIds(),
      leaseTtlMs: 1_000,
    });

    await expect(
      pool.acquire('http://localhost:3000/', { ttlMs: MAX_LEASE_TTL_MS + 1 }),
    ).rejects.toThrow(/ttlMs/i);
    await expect(pool.acquire('http://localhost:3000/', { ttlMs: 0 })).rejects.toThrow(/ttlMs/i);
    expect(pool.activeCount()).toBe(0);

    const lease = await pool.acquire('http://localhost:3000/');
    expect(() => pool.renew(lease.sessionId, MAX_LEASE_TTL_MS + 1)).toThrow(/ttlMs/i);
  });

  it('reports a kept lease’s own lifetime in keptLeaseAnswer', async () => {
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 1,
      genSessionId: counterIds(),
      leaseTtlMs: 1_000,
    });
    const lease = await pool.acquire('http://localhost:3000/', { ttlMs: 12_000 });
    const answer = keptLeaseAnswer(
      {
        sessionId: lease.sessionId,
        origin: 'http://localhost:3000',
        url: 'http://localhost:3000/',
        reload: HeldLeaseReload.RELOADED,
      },
      pool,
      'page did not connect',
    );
    expect(answer.expiresInMs).toBe(12_000);
  });
});

describe('reticle_lease renew action and acquire ttl_ms (#2316)', () => {
  it('exposes action "renew" on the merged reticle_lease tool', () => {
    const merged = TOOLS.find((t) => t.name === ReticleTool.LEASE);
    expect(merged).toBeDefined();
    expect(merged?.description).toContain('renew');
  });

  it('renews the caller’s lease (by id or omitted when unique) and enforces ownership and cap', async () => {
    let clock = 1_000;
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 2,
      genSessionId: counterIds(),
      now: () => clock,
      leaseTtlMs: 1_000,
    });
    const depsA = makeDeps(pool, 'agent-a', () => clock);
    const depsB = makeDeps(pool, 'agent-b', () => clock);

    const lease = await pool.acquire('http://localhost:3000/', { owner: 'agent-a', ttlMs: 500 });

    // Another caller cannot renew agent-a's lease.
    await expect(
      leaseTool(ReticleTool.LEASE_RENEW)(depsB, { sessionId: lease.sessionId }),
    ).rejects.toThrow(/another caller/i);

    // Owner can renew without passing sessionId when holding one lease, and extend ttl_ms.
    clock += 400;
    const res = (await leaseTool(ReticleTool.LEASE_RENEW)(depsA, { ttl_ms: 2_000 })) as {
      renewed: boolean;
      sessionId: string;
      expiresInMs: number;
      leased: number;
    };
    expect(res).toEqual({
      renewed: true,
      sessionId: lease.sessionId,
      expiresInMs: 2_000,
      leased: 1,
    });

    // Advance past the original 500ms lifetime: still alive.
    clock += 1_500;
    expect(await pool.sweepExpired()).toEqual([]);

    // Exceeding MAX_LEASE_TTL_MS is refused.
    await expect(
      leaseTool(ReticleTool.LEASE_RENEW)(depsA, { ttl_ms: MAX_LEASE_TTL_MS + 1 }),
    ).rejects.toThrow(/ttl_ms/i);

    // Once expired and reaped, renew reports that the lease expired.
    clock += 1_000;
    expect(await pool.sweepExpired()).toEqual([lease.sessionId]);
    await expect(
      leaseTool(ReticleTool.LEASE_RENEW)(depsA, { sessionId: lease.sessionId }),
    ).rejects.toThrow(/expired/i);
  });

  it('passes ttl_ms through reticle_lease acquire and reports the per-lease expiresInMs', async () => {
    const pool = new BrowserPool(fakeLauncher(), {
      maxContexts: 2,
      genSessionId: counterIds(),
      leaseTtlMs: 1_000,
    });
    const deps = makeDeps(pool, 'agent-a');
    const registerSession = (
      deps as unknown as { registerSession: (id: string, u: string) => void }
    ).registerSession;
    const origAcquire = pool.acquire.bind(pool);
    pool.acquire = async (url, opts) => {
      const l = await origAcquire(url, opts);
      registerSession(l.sessionId, 'http://localhost:3000/');
      return l;
    };

    const acquired = (await leaseTool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      ttl_ms: 10_000,
      timeout_ms: 0,
    })) as { sessionId: string; expiresInMs: number };

    expect(acquired.expiresInMs).toBe(10_000);
    expect(pool.leaseTtlMs(acquired.sessionId)).toBe(10_000);

    // Reusing the same origin with a new ttl_ms updates the lease lifetime.
    const reused = (await leaseTool(ReticleTool.LEASE_ACQUIRE)(deps, {
      url: 'http://localhost:3000/',
      ttl_ms: 15_000,
      timeout_ms: 0,
    })) as { sessionId: string; expiresInMs: number; reused?: boolean };

    expect(reused.reused).toBe(true);
    expect(reused.expiresInMs).toBe(15_000);
    expect(pool.leaseTtlMs(acquired.sessionId)).toBe(15_000);
  });
});
